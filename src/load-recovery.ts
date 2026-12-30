import {
  OFFLINE_RETRY_CHANNEL,
  offlinePageUrl,
  type OfflineProblem,
  type RetryAnswer,
} from './offline-page';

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
  on(
    event: 'did-start-navigation',
    listener: (details: {
      url: string;
      isMainFrame: boolean;
      isSameDocument: boolean;
    }) => void,
  ): unknown;
  on(event: 'destroyed', listener: () => void): unknown;
  // Messages from this window's page only.
  ipc: {
    handle(
      channel: string,
      listener: (event: {
        senderFrame: { url: string } | null;
      }) => Promise<RetryAnswer | undefined> | undefined,
    ): void;
  };
  loadURL(url: string): Promise<void> | void;
}

// What a try says about Notesploy: 'server' for an error of its own, which proves the network.
export type Reach = 'yes' | 'server' | 'no';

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
  // The system's view of the network. False is reliable, true is not.
  isNetworkUp?(): boolean;
  // Asks Notesploy whether it is there. The offline page has this done before anything is loaded,
  // so it stays as it is when there is still no answer.
  reach?(): Promise<Reach>;
  // Where to go when the page has crashed again and again. Left out, there is only another try.
  libraryUrl?: string;
  // Shown over the window while there is nothing else to see in it.
  opening?: { show(): void; hide(): void };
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
  // Notesploy can be reached again: a page that waits for that need not wait for its own timer.
  connectionBack(): void;
  hasShownOfflinePage(): boolean;
}

// Electron reports ERR_ABORTED (-3) when a navigation is replaced by another one. Not an outage.
export const ERR_ABORTED = -3;
export const ERR_INTERNET_DISCONNECTED = -106;
// Long enough for a slow connection to finish a real page before the offline page takes over.
export const FIRST_LOAD_TIMEOUT_MS = 30_000;
// With a copy on this computer there is no reason to wait that long for the server's first answer.
export const RECOVERY_TIMEOUT_MS = 8_000;
// An empty window says "starting" for a moment. After that it only looks broken.
export const OPENING_AFTER_MS = 1_500;
// The page has come but may not have been drawn yet.
const OPENING_LINGERS_MS = 1_000;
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
  // The offline page in the window, and what it says. Undefined while there is another page.
  let offlinePage: { url: string; problem: OfflineProblem } | undefined;
  // Nothing is on screen: the first page has not come yet, or the last one has crashed.
  let blank = true;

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
      if (blank && options.opening) {
        schedule(() => {
          if (blank) options.opening?.show();
        }, OPENING_AFTER_MS);
      }
      if (options.canRecover?.()) {
        schedule(() => {
          if (serial !== navigation || settled || answered) return;
          fallBack(url, connectionProblem());
        }, RECOVERY_TIMEOUT_MS);
      }
      schedule(() => {
        // A later navigation replaced this one, or the page is there: leave it alone.
        if (serial !== navigation || settled || parsed) return;
        showOfflinePage(connectionProblem());
      }, FIRST_LOAD_TIMEOUT_MS);
    }
  }

  // loadURL rejects for aborted or replaced loads; those are not errors worth surfacing.
  function startLoad(url: string) {
    void Promise.resolve(webContents.loadURL(url)).catch((error: Error) => {
      console.error('Could not load Notesploy:', error.message);
    });
  }

  const connectionProblem = () =>
    options.isNetworkUp?.() === false ? 'offline' : 'unreachable';

  function fallBack(url: string, problem: OfflineProblem) {
    const local = recovering ? undefined : options.recover?.(url);
    if (local === undefined) {
      showOfflinePage(problem);
      return;
    }
    recovering = true;
    load(local);
  }

  function showOfflinePage(problem: OfflineProblem) {
    recovering = false;
    offlineShown = true;
    const toLibrary = problem === 'crash' && options.libraryUrl !== undefined;
    const url = offlinePageUrl({
      appUrl: afterProblem(problem),
      dark: isDark(),
      problem,
      // Each view gets a longer automatic retry delay (see offline-page.ts).
      attempt: problem === 'crash' ? 0 : offlineViews++,
      button: toLibrary ? 'Open Library' : undefined,
    });
    offlinePage = { url, problem };
    load(url);
  }

  // Not back to a page that only crashes, if there is another one.
  function afterProblem(problem: OfflineProblem): string {
    return (problem === 'crash' && options.libraryUrl) || retryUrl();
  }

  // The offline page asks for another try. It goes away only when there is an answer.
  async function retry(): Promise<RetryAnswer> {
    const page = offlinePage;
    if (!page) return 'opening';
    // A copy on this computer needs no answer, and a crash is not about the connection.
    const isLocal = page.problem === 'crash' || options.canRecover?.();
    const reached =
      isLocal || !options.reach
        ? 'yes'
        : await options.reach().catch((): Reach => 'no');
    // The window may show something else by now.
    if (offlinePage !== page) return 'opening';
    if (reached === 'server') return 'server';
    if (reached === 'no') return connectionProblem();
    load(afterProblem(page.problem));
    return 'opening';
  }

  // Any other page gets no answer, and none of the app's own pages has a reason to ask.
  webContents.ipc.handle(OFFLINE_RETRY_CHANNEL, ({ senderFrame }) =>
    offlinePage && senderFrame?.url === offlinePage.url ? retry() : undefined,
  );

  // The offline page goes to the app by itself when it gets no answer from here. That try must not
  // take for ever either.
  webContents.on(
    'did-start-navigation',
    ({ url, isMainFrame, isSameDocument }) => {
      if (!isMainFrame || isSameDocument || !offlinePage || !settled) return;
      if (URL.parse(url)?.origin !== appOrigin) return;
      settled = false;
      answered = false;
      parsed = false;
      current = new URL(url).href;
      startTimers(url);
    },
  );

  webContents.on('did-navigate', (_event, url, status) => {
    answered = true;
    parsed = false;
    const isApp = URL.parse(url)?.origin === appOrigin;
    serverError = status >= 500 && isApp ? url : undefined;
    if (isApp) offlinePage = undefined;
    // The next outage starts with short waits again.
    if (isApp && status < 500) offlineViews = 0;
    if (blank && options.opening) {
      schedule(() => options.opening?.hide(), OPENING_LINGERS_MS);
    }
    blank = false;
  });

  webContents.on('dom-ready', () => {
    if (answered) {
      parsed = true;
      options.opening?.hide();
    }
    const url = serverError;
    if (url === undefined || !options.isWebApp) return;
    serverError = undefined;
    const serial = navigation;
    void options.isWebApp().then((own) => {
      if (own || serial !== navigation) return;
      settled = true;
      fallBack(url, 'server');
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
      fallBack(
        validatedURL,
        errorCode === ERR_INTERNET_DISCONNECTED
          ? 'offline'
          : connectionProblem(),
      );
    },
  );

  webContents.on('render-process-gone', () => {
    blank = true;
    offlinePage = undefined;
    if (reloads.tryTake(now())) {
      load(retryUrl());
      return;
    }
    showOfflinePage('crash');
  });

  // The window was closed. Nothing can be loaded any more, and nothing is wrong either.
  webContents.on('destroyed', () => {
    navigation++;
    blank = false;
    offlinePage = undefined;
  });

  return {
    load,
    restartTimers: () => {
      if (!settled) startTimers(current);
    },
    connectionBack: () => {
      if (offlinePage && offlinePage.problem !== 'crash') load(retryUrl());
    },
    hasShownOfflinePage: () => offlineShown,
  };
}
