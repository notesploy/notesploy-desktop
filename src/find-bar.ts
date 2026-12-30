import type { WebPreferences } from 'electron';
import type { ZoomStep } from './zoom';

// Electron-free core of the find bar: a small view over the top right of a window, with the
// search itself run on the window's page. main.ts passes the Electron classes in.
//
// The bar's page never gets text from the page being searched, only a counter such as '3 of 12'.
// What the user types goes from the bar to this module and into findInPage, and nowhere else: it
// is not logged or stored.

// Bar to main process, and the two messages back.
export const FIND_BAR_REQUEST_CHANNEL = 'notesploy:find-bar';
export const FIND_BAR_STATE_CHANNEL = 'notesploy:find-bar-state';
export const FIND_BAR_FOCUS_CHANNEL = 'notesploy:find-bar-focus';

export const MAX_QUERY_LENGTH = 500;
const TITLE_BAR_HEIGHT = 40;
const BAR_WIDTH = 376;
// With the button that searches all notes.
const WIDE_BAR_WIDTH = 540;
// The card inside is 44 px high; the rest is room for its shadow.
const BAR_HEIGHT = 60;
const CARD_MARGIN = 8;
// Keeps the page's scrollbar free.
const RIGHT_GAP = 16;

export type FindBarRequest =
  // The bar's page has loaded and is listening.
  | { type: 'ready' }
  | { type: 'query'; text: string }
  | { type: 'next' }
  | { type: 'previous' }
  // Look for the same text in all notes.
  | { type: 'search' }
  | { type: 'close' };

export interface FindBarState {
  dark: boolean;
  counter: string;
  // The last search found nothing.
  missing: boolean;
  // Nothing on this page, which only shows a part of what there is.
  elsewhere?: boolean;
  // The button that searches all notes.
  canSearchAll?: boolean;
}

export interface FindBarKeyInput {
  type: string;
  key: string;
  control: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
}

// The page being searched: the window's own webContents.
export interface FindBarPage {
  findInPage(
    text: string,
    options: { forward: boolean; findNext: boolean },
  ): number;
  stopFindInPage(action: 'clearSelection' | 'keepSelection'): void;
  focus(): void;
  getURL(): string;
  on(
    event: 'found-in-page',
    listener: (
      event: unknown,
      result: {
        requestId: number;
        activeMatchOrdinal: number;
        matches: number;
      },
    ) => void,
  ): unknown;
  on(event: 'did-navigate', listener: () => void): unknown;
  on(
    event: 'did-navigate-in-page',
    listener: (event: unknown, url: string, isMainFrame: boolean) => void,
  ): unknown;
}

export interface FindBarContents {
  loadURL(url: string): Promise<void>;
  send(channel: string, value: unknown): void;
  focus(): void;
  isFocused(): boolean;
  isDestroyed(): boolean;
  close(): void;
  on(
    event: 'before-input-event',
    listener: (
      event: { preventDefault(): void },
      input: FindBarKeyInput,
    ) => void,
  ): unknown;
  on(event: 'render-process-gone', listener: () => void): unknown;
}

export interface FindBarView {
  readonly webContents: FindBarContents;
  setBackgroundColor(color: string): void;
  setBounds(bounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  }): void;
  setVisible(visible: boolean): void;
}

export interface FindBarWindow<V> {
  readonly webContents: FindBarPage;
  readonly contentView: { addChildView(view: V): void };
  getContentSize(): number[];
  on(event: 'resize' | 'closed', listener: () => void): unknown;
}

type RequestListener = (event: { sender: unknown }, value: unknown) => void;

export interface FindBarDeps<V extends FindBarView> {
  // The view's type comes from the class below; a window takes any view.
  window: FindBarWindow<NoInfer<V>>;
  WebContentsView: new (options: { webPreferences: WebPreferences }) => V;
  ipcMain: {
    on(channel: string, listener: RequestListener): unknown;
    removeListener(channel: string, listener: RequestListener): unknown;
  };
  // Full path of find-bar-preload.cjs.
  preloadPath: string;
  isDark(): boolean;
  onZoom(step: ZoomStep): void;
  onReload(ignoringCache: boolean): void;
  // The search of all notes needs Notesploy.
  isOffline(): boolean;
  onSearchAll(text: string): void;
  devTools?: boolean;
}

export interface FindBar {
  // Shows the bar, or returns to it, with the last query selected.
  open(): void;
  // The next or the previous match. Opens the bar with the last query when it is closed. When it
  // is open, the focus stays where it is.
  next(): void;
  previous(): void;
  // Ends the search, hides the bar and gives the page the focus.
  close(): void;
  isOpen(): boolean;
  // Call when isDark() may have changed.
  refreshTheme(): void;
  // Runs by itself when the window closes.
  destroy(): void;
}

// Checks a message from the bar's preload.
export function parseFindBarRequest(
  value: unknown,
): FindBarRequest | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { type, text } = value as { type?: unknown; text?: unknown };
  switch (type) {
    case 'ready':
    case 'next':
    case 'previous':
    case 'search':
    case 'close':
      return { type };
    case 'query':
      return typeof text === 'string' && text.length <= MAX_QUERY_LENGTH
        ? { type, text }
        : undefined;
    default:
      return undefined;
  }
}

export function matchCounter(current: number, total: number): string {
  return total > 0 ? `${current} of ${total}` : 'No matches';
}

// These add their cards while one scrolls, so a note that is not on the page may well exist.
const LIST_PAGE =
  /^\/(?:library(?:\/(?:collections|spaces)(?:\/[^/]+)?)?|bookmarks)$/;

export function isListPage(url: string): boolean {
  return LIST_PAGE.test(URL.parse(url)?.pathname ?? '');
}

// The bar sits right under the title strip, so it never covers the caption buttons.
export function findBarBounds(contentWidth: number, isWide = false) {
  const width = Math.min(isWide ? WIDE_BAR_WIDTH : BAR_WIDTH, contentWidth);
  return {
    x: Math.max(0, contentWidth - width - RIGHT_GAP),
    y: TITLE_BAR_HEIGHT,
    width,
    height: BAR_HEIGHT,
  };
}

// The web app's own light and dark colours (--popover, --border, --accent and so on).
const STYLES = `
  html { color-scheme: light; --bg: #ffffff; --fg: #17121f; --muted: #5b536a; --line: #e2dbee; --hover: #eee8fb; --ring: #623cad; --missing: #b42318; --shadow: rgb(23 18 31 / 16%); }
  html.dark { color-scheme: dark; --bg: #231b2d; --fg: #f3edf9; --muted: #c5b8d2; --line: #423450; --hover: #342747; --ring: #b79af5; --missing: #fda29b; --shadow: rgb(0 0 0 / 45%); }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; background: transparent; overflow: hidden; }
  body {
    padding: ${CARD_MARGIN}px;
    color: var(--fg);
    font: 14px/20px system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
    user-select: none;
    cursor: default;
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 2px;
    height: 100%;
    padding: 0 6px 0 14px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--bg);
    box-shadow: 0 2px 7px var(--shadow);
  }
  input {
    flex: 1;
    min-width: 0;
    padding: 0;
    border: 0;
    outline: 0;
    background: transparent;
    color: inherit;
    font: inherit;
  }
  input::placeholder { color: var(--muted); opacity: 1; }
  #counter {
    padding: 0 8px;
    color: var(--muted);
    font-size: 13px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  html.missing #counter { color: var(--missing); }
  html.elsewhere #counter { color: var(--muted); }
  #search-all { display: none; width: auto; margin-right: 6px; padding: 0 10px; color: var(--ring); font-size: 13px; font-weight: 500; white-space: nowrap; }
  html.can-search-all #search-all { display: block; }
  .line { width: 1px; height: 20px; margin-right: 4px; background: var(--line); }
  button {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    padding: 0;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: inherit;
  }
  button:hover { background: var(--hover); }
  button:disabled { background: transparent; opacity: 0.4; }
  button:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
  svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
`;

function button(id: string, label: string, keys: string, path: string): string {
  return `<button type="button" id="${id}" aria-label="${label}" title="${label} (${keys})"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg></button>`;
}

// The bar's page. It runs no script of its own: find-bar-preload.ts listens to its controls from
// the preload's isolated world, so the policy can refuse every script.
export function renderFindBar(dark: boolean): string {
  return `<!DOCTYPE html>
<html lang="en"${dark ? ' class="dark"' : ''}>
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <meta name="referrer" content="no-referrer">
  <title>Find in page</title>
  <style>${STYLES}</style>
</head>
<body>
  <div class="bar" role="search">
    <input type="text" id="query" aria-label="Find in page" placeholder="Find in page" maxlength="${MAX_QUERY_LENGTH}" autocomplete="off" autocapitalize="off" spellcheck="false" autofocus>
    <span id="counter" role="status"></span>
    <button type="button" id="search-all" title="Search all notes (Enter)">Search all notes</button>
    <span class="line" aria-hidden="true"></span>
    ${button('previous', 'Previous match', 'Shift+Enter', 'M6 15l6-6 6 6')}
    ${button('next', 'Next match', 'Enter', 'M6 9l6 6 6-6')}
    ${button('close', 'Close find bar', 'Esc', 'M6 6l12 12M18 6L6 18')}
  </div>
</body>
</html>`;
}

export function findBarUrl(dark: boolean): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(renderFindBar(dark))}`;
}

function pathOf(url: string): string | undefined {
  return URL.parse(url)?.pathname;
}

export function createFindBar<V extends FindBarView>(
  deps: FindBarDeps<V>,
): FindBar {
  const { window } = deps;
  const page = window.webContents;
  // Made on first use and then kept, so opening the bar again is instant.
  let view: V | undefined;
  let ready = false;
  let open = false;
  let destroyed = false;

  let query = '';
  // Whether the page has a search running that next and previous can step through.
  let searching = false;
  let requestId = 0;
  let counter = '';
  let missing = false;
  let isElsewhere = false;
  let canSearchAll = false;
  let pagePath: string | undefined;

  function sendState(): void {
    if (!view || !ready) return;
    const state: FindBarState = { dark: deps.isDark(), counter, missing };
    if (isElsewhere) state.elsewhere = true;
    if (canSearchAll) state.canSearchAll = true;
    view.webContents.send(FIND_BAR_STATE_CHANNEL, state);
  }

  function setCounter(text: string, nothingFound = false): void {
    const wasWide = canSearchAll;
    missing = nothingFound;
    isElsewhere = nothingFound && isListPage(page.getURL());
    canSearchAll = isElsewhere && !deps.isOffline();
    counter = isElsewhere ? 'Not on this page' : text;
    if (open && canSearchAll !== wasWide) place();
    sendState();
  }

  function find(forward: boolean): void {
    if (query === '') return;
    // Electron's findNext means "start a new search", despite its name.
    requestId = page.findInPage(query, { forward, findNext: !searching });
    searching = true;
  }

  function endSearch(action: 'clearSelection' | 'keepSelection'): void {
    page.stopFindInPage(action);
    searching = false;
    setCounter('');
  }

  function search(text: string): void {
    query = text;
    if (text === '') {
      endSearch('clearSelection');
      return;
    }
    searching = false;
    find(true);
  }

  // Like Chrome, the match stays selected in the page after the bar has gone.
  function hide(): void {
    if (!open) return;
    open = false;
    endSearch('keepSelection');
    view?.setVisible(false);
  }

  function close(): void {
    if (!open) return;
    hide();
    page.focus();
  }

  function place(): void {
    view?.setBounds(findBarBounds(window.getContentSize()[0], canSearchAll));
  }

  // Reload and zoom from the bar mean the page, not the bar itself that has the focus.
  function handlePageKey(input: FindBarKeyInput): boolean {
    if (input.type !== 'keyDown' || input.alt) return false;
    if (input.key === 'F5') {
      deps.onReload(input.control || input.shift);
      return true;
    }
    if (!input.control && !input.meta) return false;
    switch (input.key) {
      case '=':
      case '+':
        deps.onZoom('in');
        return true;
      case '-':
        deps.onZoom('out');
        return true;
      case '0':
        deps.onZoom('reset');
        return true;
      case 'r':
      case 'R':
        deps.onReload(input.shift);
        return true;
      default:
        return false;
    }
  }

  function closeView(): void {
    const contents = view?.webContents;
    view = undefined;
    ready = false;
    // Electron does not close the webContents of a view when its window goes away.
    if (contents && !contents.isDestroyed()) contents.close();
  }

  function createView(): V {
    const created = new deps.WebContentsView({
      webPreferences: {
        preload: deps.preloadPath,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        webviewTag: false,
        spellcheck: false,
        devTools: deps.devTools ?? false,
      },
    });
    view = created;
    created.setBackgroundColor('#00000000');
    created.webContents.on('before-input-event', (event, input) => {
      if (handlePageKey(input)) event.preventDefault();
    });
    // The next open makes a new bar.
    created.webContents.on('render-process-gone', () => {
      if (view !== created) return;
      ready = false; // Nothing is left to send to.
      close();
      closeView();
    });
    window.contentView.addChildView(created);
    created.webContents.loadURL(findBarUrl(deps.isDark())).catch(() => {
      // The window was closed before the bar had loaded.
    });
    return created;
  }

  function focusBar(): void {
    if (ready) view?.webContents.send(FIND_BAR_FOCUS_CHANNEL, query);
  }

  function handleRequest(event: { sender: unknown }, value: unknown): void {
    if (!view || event.sender !== view.webContents) return;
    const request = parseFindBarRequest(value);
    if (!request) return;
    if (request.type === 'ready') {
      ready = true;
      sendState();
      if (open) focusBar();
      return;
    }
    if (!open) return;
    if (request.type === 'query') search(request.text);
    else if (request.type === 'close') close();
    else if (request.type === 'search') searchAll();
    else find(request.type === 'next');
  }

  function searchAll(): void {
    if (!canSearchAll || deps.isOffline()) return;
    close();
    deps.onSearchAll(query);
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    open = false;
    deps.ipcMain.removeListener(FIND_BAR_REQUEST_CHANNEL, handleRequest);
    closeView();
  }

  deps.ipcMain.on(FIND_BAR_REQUEST_CHANNEL, handleRequest);

  page.on('found-in-page', (_event, result) => {
    // A late answer to an earlier query must not replace the counter.
    if (!open || !searching || result.requestId !== requestId) return;
    setCounter(
      matchCounter(result.activeMatchOrdinal, result.matches),
      result.matches === 0,
    );
  });

  // A new document ends the search. The focus moves only if the bar had it: the user may be in
  // another window by now.
  page.on('did-navigate', () => {
    if (!open) return;
    const hadFocus = view?.webContents.isFocused() ?? false;
    hide();
    if (hadFocus) page.focus();
  });

  // The web app changes pages without a new document. The bar stays, but the counter was about
  // the old content; the next Enter searches the new one.
  page.on('did-navigate-in-page', (_event, url, isMainFrame) => {
    if (!open || !isMainFrame) return;
    const path = pathOf(url);
    if (path === pagePath) return;
    pagePath = path;
    if (searching) endSearch('keepSelection');
  });

  window.on('resize', () => {
    if (open) place();
  });
  window.on('closed', destroy);

  function show(): void {
    if (destroyed) return;
    const bar = view ?? createView();
    if (!open) {
      open = true;
      pagePath = pathOf(page.getURL());
      sendState();
      place();
      bar.setVisible(true);
    }
    bar.webContents.focus();
    focusBar();
  }

  function step(forward: boolean): void {
    if (!open) show();
    if (open) find(forward);
  }

  return {
    open: show,
    next: () => step(true),
    previous: () => step(false),
    close,
    isOpen: () => open,
    refreshTheme: sendState,
    destroy,
  };
}
