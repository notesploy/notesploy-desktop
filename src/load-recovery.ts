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
    event: 'did-navigate',
    listener: (event: unknown, url: string, status: number) => void,
  ): unknown;
  on(event: 'dom-ready', listener: () => void): unknown;
  on(
    event: 'render-process-gone',
    listener: (event: unknown, details: { reason: string }) => void,
  ): unknown;
  on(event: 'unresponsive', listener: () => void): unknown;
  on(event: 'responsive', listener: () => void): unknown;
  on(event: 'destroyed', listener: () => void): unknown;
  loadURL(url: string): Promise<void> | void;
}

export interface LoadRecoveryOptions {
  appUrl: string;
  // Where the offline page's Try again and timed retry go. Defaults to appUrl. The caller passes
  // a pending deep link's target here, so a retry lands on the link rather than the home page.
  retryUrl?(): string;
  // Whether a page that does not load can be shown from this computer instead.
  canRecover?(): boolean;
  // Called when a page did not load. Returns the address to load in its place, or undefined when
  // there is nothing but the offline page.
  recover?(url: string): string | undefined;
  // Whether the page now shown was made by the web app. A server error that was not comes from
  // something in between, and is no page to leave the user with.
  isWebApp?(): Promise<boolean>;
  isDark(): boolean;
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
}

export interface LoadRecovery {
  // Loads a URL in the window and arms the stall timer for app-origin pages. Main must load
  // through this so the timer covers every navigation it starts.
  load(url: string): void;
  // The user has thought about leaving the page. The time for the new one starts only now.
  restartTimers(): void;
  isUnresponsive(): boolean;
  hasShownOfflinePage(): boolean;
}

// Electron reports ERR_ABORTED (-3) when a navigation is replaced by another one. Not an outage.
export const ERR_ABORTED = -3;
// Long enough for a slow connection to finish a real page before the offline page takes over.
export const FIRST_LOAD_TIMEOUT_MS = 30_000;
// With a copy on this computer there is no reason to wait that long for the server's first answer.
export const RECOVERY_TIMEOUT_MS = 8_000;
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
  const { appUrl, isDark, now, setTimeout: schedule } = options;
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
  // The server has answered and the page is being shown, even if parts are still loading.
  let answered = false;
  // The whole page is there, even if a picture on it never comes.
  let parsed = false;
  // The page is a server error of the app's own address.
  let serverError: string | undefined;
  let current = '';
  // Set while a page from this computer is loading, so a failure there does not start over.
  let recovering = false;
  let offlineShown = false;
  let offlineViews = 0;
  let unresponsive = false;

  function load(url: string) {
    settled = false;
    answered = false;
    parsed = false;
    current = new URL(url).href;
    startTimers(url);
    startLoad(url);
  }

  function startTimers(url: string) {
    const serial = ++navigation;
    if (new URL(url).origin === appOrigin) {
      if (options.canRecover?.()) {
        schedule(() => {
          if (serial !== navigation || settled || answered) return;
          fallBack(url);
        }, RECOVERY_TIMEOUT_MS);
      }
      schedule(() => {
        // A later navigation replaced this one, or the page is there: leave it alone.
        if (serial !== navigation || settled || parsed) return;
        showOfflinePage();
      }, FIRST_LOAD_TIMEOUT_MS);
    }
  }

  // loadURL rejects for aborted or replaced loads; those are not errors worth surfacing.
  function startLoad(url: string) {
    void Promise.resolve(webContents.loadURL(url)).catch((error: Error) => {
      console.error('Could not load Notesploy:', error.message);
    });
  }

  function fallBack(url: string) {
    const local = recovering ? undefined : options.recover?.(url);
    if (local === undefined) {
      showOfflinePage();
      return;
    }
    recovering = true;
    load(local);
  }

  function showOfflinePage() {
    recovering = false;
    offlineShown = true;
    // Each view gets a longer automatic retry delay (see offline-page.ts).
    const url = offlinePageUrl({
      appUrl: retryUrl(),
      dark: isDark(),
      attempt: offlineViews++,
    });
    load(url);
  }

  webContents.on('did-navigate', (_event, url, status) => {
    answered = true;
    parsed = false;
    serverError =
      status >= 500 && URL.parse(url)?.origin === appOrigin ? url : undefined;
  });

  webContents.on('dom-ready', () => {
    if (answered) parsed = true;
    const url = serverError;
    if (url === undefined || !options.isWebApp) return;
    serverError = undefined;
    const serial = navigation;
    void options.isWebApp().then((own) => {
      if (own || serial !== navigation) return;
      settled = true;
      fallBack(url);
    });
  });

  webContents.on('did-finish-load', () => {
    settled = true;
    recovering = false;
  });

  webContents.on(
    'did-fail-load',
    (_event, errorCode, _errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame) return;
      if (errorCode === ERR_ABORTED) {
        // The page refused to be left (it has unsaved text), or a download began. The page that
        // was there is still there, so nothing may replace it when the timer runs out.
        if (validatedURL === current) settled = true;
        return;
      }
      settled = true;
      // The offline page itself failed to load. Show it rather than looping.
      if (validatedURL.startsWith('data:')) return;
      fallBack(validatedURL);
    },
  );

  webContents.on('render-process-gone', () => {
    if (reloads.tryTake(now())) {
      load(retryUrl());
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

  // The window was closed. Nothing can be loaded any more, and nothing is wrong either.
  webContents.on('destroyed', () => {
    navigation++;
  });

  return {
    load,
    restartTimers: () => {
      if (!settled) startTimers(current);
    },
    isUnresponsive: () => unresponsive,
    hasShownOfflinePage: () => offlineShown,
  };
}
