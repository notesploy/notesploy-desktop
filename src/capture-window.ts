import { showWindow, type LifecycleWindow } from './background';
import {
  captureBounds,
  contentKind,
  isOn,
  isResized,
  parseSize,
} from './capture-bounds';
import type { CaptureStart } from './capture-clipboard';
import {
  LINK_ONLY_HELPS,
  loneLink,
  onlyLink,
  parseCapture,
  type CaptureInput,
} from './capture-input';
import {
  CAPTURE_SHOW_CHANNEL,
  capturePageUrl,
  connectionLine,
  NOT_KEPT,
  type CaptureConnection,
  type CaptureReply,
  type CaptureShow,
} from './capture-page';
import { isWorkspacePath } from './last-page';
import type { CaptureAccess, CaptureResult } from './offline/capture-results';
import { NOT_ACCEPTED, OUT_OF_NOTES } from './offline/sender';
import { buildQuickCaptureUrl, SHARE_PATH } from './quick-capture';
import type { QuitGuard } from './safe-quit';
import { isAllowedOrigin } from './security';
import type { Rect } from './window-state';

// Electron-free core of the quick capture window. It shows the shell's own form (capture-page.ts),
// so a press of the shortcut waits for nothing and nothing leaves the computer before Save. Only
// when nobody is signed in, or nothing can be stored here, does it show a page of the web app.

export const NOT_ADDED_NOTICE =
  'You have unsaved text here, so what you just copied was not added. Paste it here, or save this first.';
export const SIGN_IN_PATH = '/login?for=share';
/** The form is there by then, and is filled when the clipboard answers. */
const CLIPBOARD_WITHIN_MS = 250;
const LARGEST_ZOOM = 2;
/** After the answer to a quit, the windows close within a moment. */
const RELEASED_MS = 10_000;
/** So that a window that comes back does not lie exactly on the next one. */
const BESIDE = 32;
export const SIGNED_OUT =
  'You’re signed out. Sign in to Notesploy, then save this again. Your text stays here.';
const NOBODY_KNOWN_OFFLINE =
  'You’re offline, and Notesploy can’t check who is signed in. Your text stays here. Try again when you’re online.';
const NOBODY_KNOWN =
  'Notesploy can’t check who is signed in right now. Your text stays here. Try again in a moment.';

export interface CaptureKey {
  type: string;
  key: string;
  control: boolean;
  meta: boolean;
  isComposing: boolean;
  isAutoRepeat: boolean;
}

export interface CaptureContents {
  send(channel: string, value: CaptureShow): void;
  on(
    event: 'before-input-event',
    listener: (event: { preventDefault(): void }, input: CaptureKey) => void,
  ): unknown;
  /** Here preventDefault() means: leave the page in any case. */
  on(
    event: 'will-prevent-unload',
    listener: (event: { preventDefault(): void }) => void,
  ): unknown;
  on(
    event: 'did-navigate',
    listener: (event: unknown, url: string) => void,
  ): unknown;
  on(
    event: 'did-navigate-in-page',
    listener: (event: unknown, url: string, isMainFrame: boolean) => void,
  ): unknown;
}

export interface CaptureWindow extends LifecycleWindow {
  readonly webContents: CaptureContents;
  isDestroyed(): boolean;
  showInactive(): void;
  close(): void;
  destroy(): void;
  getNormalBounds(): Rect;
  setBounds(bounds: Rect): void;
  setAlwaysOnTop(flag: boolean, level?: 'floating'): void;
  on(
    event: 'close' | 'session-end',
    listener: (event: { preventDefault(): void }) => void,
  ): unknown;
  on(event: 'closed', listener: () => void): unknown;
}

/** What the window needs to know when a page of the web app does not load. */
export interface CaptureLoading {
  retryUrl(): string;
  /** The form's address, if it can take over. */
  recover(): string | undefined;
}

export interface CaptureEvent {
  sender: unknown;
  senderFrame: { url: string; parent: unknown } | null;
}

export interface CaptureWindowDeps<W extends CaptureWindow> {
  appOrigin: string;
  isMac: boolean;
  readClipboard(): Promise<CaptureStart>;
  /** Whether the form can be used at this moment. */
  canCapture(): boolean;
  /** The same, but finds out first who is signed in. */
  access(): Promise<CaptureAccess>;
  capture(input: CaptureInput, isOpen: () => boolean): Promise<CaptureResult>;
  connection(): CaptureConnection;
  /** Makes a hidden window, and the function that loads an address in it. */
  createWindow(
    bounds: Rect,
    loading: CaptureLoading,
  ): { window: W; load(url: string): void };
  showWhenReady(window: W): void;
  /** The free part of the screen the person is using. */
  workArea(): Rect;
  /** The zoom the person has chosen for Notesploy, 1 for 100%. */
  zoom(): number;
  readSize(): string | undefined;
  writeSize(size: string): void;
  isDark(): boolean;
  /** Gives the frame of the window the colours of isDark(). */
  paint(window: W): void;
  /** Asks whether to close a form with unsaved text. */
  confirmClose(window: W): Promise<boolean>;
  isQuitting(): boolean;
  cancelQuit(): void;
  quit(): void;
  /** Shows a note in the main window. */
  openNote(path: string): void;
  /** The share page has saved something as this note. */
  savedByPage(path: string): void;
  /** Somebody has signed in here, while the main window still shows the sign-in page. */
  refreshMainWindow(): void;
  notify(title: string, body: string): void;
  /** Called for every successful capture, once its window is gone. */
  onCaptureSaved?(): void;
  /** One of these windows is gone, and the app goes on. */
  onClosed?(): void;
  log(message: string): void;
}

interface Open<W> {
  window: W;
  load(url: string): void;
  /** What the window shows. */
  access: CaptureAccess;
  phase: 'writing' | 'saving' | 'done';
  /** What it was opened with. Kept through a sign-in. */
  start: CaptureStart;
  /** It holds text of the person's own that is not saved. */
  typed: boolean;
  /** The address of the form, while that is what it shows. */
  formUrl?: string;
  /** What the form is told once it listens. */
  unsent: CaptureShow[];
  isListening: boolean;
  /** The page of the web app it shows, if any. */
  path?: string;
  connection: string;
  placed: Rect;
  threadId?: string;
  saves: number;
  /** Closed by the person while it was still saving. */
  inBackground: boolean;
  /** The question about unsaved text, while it is open. */
  asking?: Promise<boolean>;
  /** The person has agreed to lose the text, because the app quits. */
  releasedUntil: number;
  /** Closing it is part of a quit. */
  isQuitting: boolean;
  mainIsLoaded: boolean;
}

/** What the form says once a capture is safe. */
function savedReply(
  result: Extract<CaptureResult, { state: 'saved' | 'waiting' }>,
  mode: CaptureInput['mode'],
  connection: CaptureConnection,
  isSignedIn: boolean,
): CaptureReply {
  if (result.state === 'saved') {
    return {
      state: 'saved',
      title: 'Saved',
      text:
        mode === 'bookmark'
          ? 'Only the link, without notes.'
          : 'Your notes are being prepared.',
      canOpen: result.threadId !== undefined,
    };
  }
  const later = !isSignedIn
    ? 'It goes to your Library when you’ve signed in again.'
    : connection === 'offline'
      ? 'It goes to your Library when you’re back online.'
      : connection === 'unreachable'
        ? 'It goes to your Library when Notesploy can be reached.'
        : 'It goes to your Library in a few minutes.';
  return {
    state: 'saved',
    title: 'Saved on this computer',
    text: later,
    canOpen: false,
  };
}

/** Why the server did not take it, and what still works. */
function refusal(reason: string, { mode, body }: CaptureInput): string {
  if (reason === NOT_ACCEPTED) return `${reason} Your text is still here.`;
  if (mode === 'bookmark') return reason;
  const link = onlyLink(body.sourceUrl ?? body.pastedText ?? '');
  const help = link === undefined ? '' : ` ${LINK_ONLY_HELPS}`;
  return reason === OUT_OF_NOTES
    ? `${reason} They come back on the 1st.${help}`
    : reason;
}

const isSignedInPage = (path: string) =>
  path === SHARE_PATH ||
  path.startsWith('/onboarding') ||
  isWorkspacePath(path);

const isNote = (path: string) =>
  path.startsWith('/threads/') && isWorkspacePath(path);

export function createCaptureWindow<W extends CaptureWindow>(
  deps: CaptureWindowDeps<W>,
) {
  // Usually one. A second one while the first, already out of sight, is still saving.
  let windows: Open<W>[] = [];
  let isStarting = false;
  /** The window a sign-in in the browser was started from, if it was one of these. */
  let signingIn: Open<W> | undefined;

  const current = () => windows.findLast((open) => !open.inBackground);
  const isAlive = (open: Open<W> | undefined): open is Open<W> =>
    open !== undefined && windows.includes(open);
  const tell = (open: Open<W>, show: CaptureShow) => {
    if (!open.isListening) open.unsent.push(show);
    else open.window.webContents.send(CAPTURE_SHOW_CHANNEL, show);
  };
  const zoom = () => Math.min(deps.zoom(), LARGEST_ZOOM);
  /** The share page has a link that was typed by hand. It does not ask before it goes. */
  const holdsLink = ({ access, typed, path }: Open<W>) =>
    access === 'page' && typed && path === SHARE_PATH;

  /** The window a message comes from. Only the form this process itself has loaded counts. */
  const senderOf = ({ sender, senderFrame }: CaptureEvent) =>
    windows.find(
      (open) =>
        open.formUrl !== undefined &&
        open.window.webContents === sender &&
        senderFrame?.parent === null &&
        senderFrame.url === open.formUrl,
    );

  function boundsFor(access: CaptureAccess, start: CaptureStart): Rect {
    return captureBounds({
      workArea: deps.workArea(),
      kind: access === 'form' ? contentKind(start.text) : 'page',
      chosen: parseSize(deps.readSize()),
      zoom: zoom(),
    });
  }

  function place(open: Open<W>): void {
    open.placed = boundsFor(open.access, open.start);
    open.window.setBounds(open.placed);
  }

  /** A form of another size is wanted again next time. */
  function rememberSize({ access, window, placed }: Open<W>): void {
    if (access !== 'form') return;
    const now = window.getNormalBounds();
    if (!isResized(placed, now)) return;
    deps.writeSize(JSON.stringify({ width: now.width, height: now.height }));
  }

  /** The address of what the window shows, from the start. */
  function address(open: Open<W>): string {
    open.phase = 'writing';
    open.typed = false;
    open.formUrl = undefined;
    open.unsent = [];
    open.isListening = false;
    if (open.access === 'sign-in') {
      return new URL(SIGN_IN_PATH, deps.appOrigin).href;
    }
    if (open.access === 'page') {
      const link = loneLink(open.start.text) ?? '';
      return buildQuickCaptureUrl(deps.appOrigin, link);
    }
    open.connection = connectionLine(deps.connection());
    open.formUrl = capturePageUrl({
      start: open.start,
      dark: deps.isDark(),
      connection: open.connection,
      isMac: deps.isMac,
    });
    return open.formUrl;
  }

  function loadPage(open: Open<W>): void {
    // Over the page the person copies from. A page of the web app may need the browser beside it.
    open.window.setAlwaysOnTop(open.access === 'form', 'floating');
    open.load(address(open));
    const { text } = open.start;
    if (open.access === 'page' && text !== '' && !loneLink(text)) {
      deps.notify(
        'Quick capture can only save links here',
        'This computer has no protected storage, which copied text would need.',
      );
    }
  }

  function bringForward(open: Open<W>): void {
    const now = open.window.getNormalBounds();
    if (!isOn(deps.workArea(), now)) {
      const isOwnSize = isResized(open.placed, now);
      const { x, y, width, height } = boundsFor(open.access, open.start);
      open.window.setBounds(
        isOwnSize
          ? { x, y, width: now.width, height: now.height }
          : { x, y, width, height },
      );
      if (!isOwnSize) open.placed = { x, y, width, height };
    }
    showWindow(open.window);
  }

  function confirmClose(open: Open<W>): Promise<boolean> {
    if (open.asking) return open.asking;
    bringForward(open);
    open.asking = deps
      .confirmClose(open.window)
      .catch(() => false)
      .finally(() => {
        open.asking = undefined;
      });
    return open.asking;
  }

  /** The page has text of its own and refuses to go. */
  async function askBeforeClosing(
    open: Open<W>,
    event: { preventDefault(): void },
  ): Promise<void> {
    if (deps.isQuitting() && Date.now() < open.releasedUntil) {
      event.preventDefault();
      return;
    }
    if (deps.isQuitting()) {
      // The quit has stopped here. It goes on after the answer.
      open.isQuitting = true;
      deps.cancelQuit();
    }
    if (open.asking) return;
    const isClosing = await confirmClose(open);
    const { isQuitting } = open;
    open.isQuitting = false;
    if (!isClosing || !isAlive(open)) return;
    open.window.destroy();
    if (isQuitting) deps.quit();
  }

  /** The same for the share page, which goes without a word. */
  async function askForLink(open: Open<W>): Promise<void> {
    const isClosing = await confirmClose(open);
    if (isClosing && isAlive(open)) open.window.destroy();
  }

  async function afterSignIn(open: Open<W>): Promise<void> {
    const access = await deps.access();
    if (!isAlive(open) || open.access !== 'sign-in') return;
    if (access === 'sign-in') return;
    if (!open.mainIsLoaded) deps.refreshMainWindow();
    open.access = access;
    place(open);
    loadPage(open);
  }

  function navigated(open: Open<W>, url: string): void {
    const before = open.path;
    const path = isAllowedOrigin(url, deps.appOrigin)
      ? new URL(url).pathname
      : undefined;
    open.path = path;
    if (path === undefined) return;
    if (open.access === 'sign-in') {
      if (isSignedInPage(path)) void afterSignIn(open);
      return;
    }
    if (open.access !== 'page') return;
    // The session has ended. After the sign-in the same link is offered again.
    if (path === '/login') open.access = 'sign-in';
    if (before !== SHARE_PATH) return;
    // Saved or cancelled there.
    if (isNote(path) || path === '/library') open.typed = false;
    if (isNote(path)) {
      open.saves++;
      deps.savedByPage(path);
      open.window.close();
    } else if (path === '/library') {
      open.window.close();
    }
  }

  function keyPressed(
    open: Open<W>,
    event: { preventDefault(): void },
    { type, key, control, meta, isComposing, isAutoRepeat }: CaptureKey,
  ): void {
    if (type !== 'keyDown') return;
    if (key === 'Escape' && !isComposing) {
      // On other pages of the web app it closes a dialog of theirs.
      const isOurs =
        open.access !== 'page' ||
        open.path === undefined ||
        open.path === SHARE_PATH;
      if (!isOurs) return;
      event.preventDefault();
      if (!isAutoRepeat) open.window.close();
    } else if (open.access === 'form') {
      // There is nothing to load again, only something to lose.
      const isReload =
        key === 'F5' || (key.toLowerCase() === 'r' && (control || meta));
      if (isReload) event.preventDefault();
    } else if (key.length === 1) {
      open.typed = true;
    }
  }

  function create(start: CaptureStart, access: CaptureAccess): void {
    const placed = boundsFor(access, start);
    const { window, load } = deps.createWindow(placed, {
      retryUrl: () => address(open),
      recover: () => {
        if (!deps.canCapture()) return undefined;
        open.access = 'form';
        place(open);
        window.setAlwaysOnTop(true, 'floating');
        return address(open);
      },
    });
    const open: Open<W> = {
      window,
      load,
      access,
      phase: 'writing',
      start,
      typed: false,
      unsent: [],
      isListening: false,
      connection: '',
      placed,
      saves: 0,
      inBackground: false,
      releasedUntil: 0,
      isQuitting: false,
      mainIsLoaded: false,
    };
    windows.push(open);

    window.on('close', (event) => {
      rememberSize(open);
      if (deps.isQuitting()) return;
      if (holdsLink(open)) {
        event.preventDefault();
        void askForLink(open);
        return;
      }
      if (open.phase !== 'saving') return;
      // Gone for the person, but the answer may still be a refusal, and the text is in there.
      event.preventDefault();
      open.inBackground = true;
      window.hide();
    });
    window.on('closed', () => {
      windows = windows.filter((other) => other !== open);
      if (deps.isQuitting()) return;
      for (let count = 0; count < open.saves; count++) deps.onCaptureSaved?.();
      deps.onClosed?.();
    });
    const contents = window.webContents;
    contents.on('before-input-event', (event, input) =>
      keyPressed(open, event, input),
    );
    contents.on(
      'will-prevent-unload',
      (event) => void askBeforeClosing(open, event),
    );
    contents.on('did-navigate', (_event, url) => navigated(open, url));
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) navigated(open, url);
    });

    deps.showWhenReady(window);
    loadPage(open);
  }

  /** Puts something new into the open form, unless that would cost the person their own text. */
  function refill(open: Open<W>, start: CaptureStart): void {
    if (open.typed) {
      if (start.text !== '' && start.text !== open.start.text) {
        tell(open, { type: 'notice', text: NOT_ADDED_NOTICE });
      }
      return;
    }
    const isSame =
      open.phase === 'writing' &&
      start.text === open.start.text &&
      start.notice === open.start.notice;
    if (isSame) return;
    const isSameKind =
      contentKind(start.text) === contentKind(open.start.text) ||
      isResized(open.placed, open.window.getNormalBounds());
    open.start = start;
    open.phase = 'writing';
    if (!isSameKind) place(open);
    tell(open, { type: 'start', start });
  }

  function present(start: CaptureStart, access: CaptureAccess): void {
    const open = current();
    if (open?.phase === 'saving') {
      // It goes on out of sight, and comes back only if there is something to say.
      open.inBackground = true;
      open.window.hide();
      create(start, access);
      return;
    }
    if (!open) {
      create(start, access);
      return;
    }
    if (open.access === 'form' && (open.typed || access === 'form')) {
      refill(open, start);
    } else if (open.access !== access && !holdsLink(open)) {
      open.start = start;
      open.access = access;
      place(open);
      loadPage(open);
    } else {
      // A sign-in goes on, and so does a link that was typed or corrected by hand.
      const isNew = start.text !== open.start.text;
      if (start.text !== '') open.start = start;
      if (access === 'page' && isNew && !open.typed) loadPage(open);
    }
    bringForward(open);
  }

  async function begin(reading: Promise<CaptureStart>): Promise<void> {
    // Keys that are held down come again and again.
    if (isStarting) return;
    isStarting = true;
    try {
      const access = deps.canCapture() ? 'form' : await deps.access();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const start = await Promise.race([
        reading,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), CLIPBOARD_WITHIN_MS);
        }),
      ]);
      clearTimeout(timer);
      present(start ?? { text: '' }, access);
      if (start) return;
      // Some programs hand over what was copied only after a while.
      const open = current();
      void reading.then((late) => {
        if (!isAlive(open) || open.phase !== 'writing') return;
        if (open.access === 'form') refill(open, late);
        else open.start = late;
      });
    } catch (error) {
      deps.log(`Quick capture did not open: ${(error as Error).message}`);
    } finally {
      isStarting = false;
    }
  }

  /** Why the form cannot save at the moment, if so. */
  async function obstacle(): Promise<string | undefined> {
    if (deps.canCapture()) return undefined;
    const access = await deps.access();
    if (access === 'sign-in') return SIGNED_OUT;
    if (access === 'page') return NOT_KEPT;
    if (deps.canCapture()) return undefined;
    return deps.connection() === 'offline'
      ? NOBODY_KNOWN_OFFLINE
      : NOBODY_KNOWN;
  }

  async function saveFrom(
    open: Open<W>,
    capture: CaptureInput,
  ): Promise<CaptureReply> {
    const message = await obstacle();
    if (message !== undefined) return { state: 'refused', message };
    const result = await deps.capture(capture, () => isAlive(open));
    if (result.state === 'refused') {
      return { state: 'refused', message: refusal(result.reason, capture) };
    }
    if (result.state === 'saved') {
      const { threadId } = result;
      const isKnown = threadId !== undefined && isNote(`/threads/${threadId}`);
      open.threadId = isKnown ? threadId : undefined;
      result.threadId = open.threadId;
    }
    return savedReply(
      result,
      capture.mode,
      deps.connection(),
      deps.canCapture(),
    );
  }

  /** It was closed while it was saving, and there is something to say after all. */
  function comeBack(open: Open<W>): void {
    if (current() !== undefined) {
      const { x, y, width, height } = open.window.getNormalBounds();
      const bounds = { x: x + BESIDE, y: y + BESIDE, width, height };
      open.window.setBounds(bounds);
    }
    open.inBackground = false;
    // Without taking the keys away from what the person does by now.
    open.window.showInactive();
  }

  return {
    /** The shortcut, the tray and the menu. */
    start: () => begin(deps.readClipboard()),

    /** Something to save that did not come from the clipboard. */
    startWith: (text: string) => begin(Promise.resolve({ text: text.trim() })),

    /** The form wants to save what is in it. */
    async save(event: CaptureEvent, value: unknown): Promise<CaptureReply> {
      const open = senderOf(event);
      if (!open || open.phase !== 'writing') {
        return { state: 'refused', message: NOT_KEPT };
      }
      const check = parseCapture(value);
      if (!check.ok) return { state: 'refused', message: check.message };
      open.phase = 'saving';
      const reply = await saveFrom(open, check.capture).catch(
        (): CaptureReply => ({ state: 'refused', message: NOT_KEPT }),
      );
      if (!isAlive(open)) return reply;
      if (reply.state === 'refused') {
        open.phase = 'writing';
        if (open.inBackground) comeBack(open);
        return reply;
      }
      open.phase = 'done';
      open.typed = false;
      open.saves++;
      if (open.inBackground) open.window.destroy();
      return reply;
    },

    typed(event: CaptureEvent, hasOwnText: unknown): void {
      const open = senderOf(event);
      if (!open) return;
      open.typed = hasOwnText === true;
      if (open.isListening) return;
      // The form says so first of all, when it is ready.
      open.isListening = true;
      for (const show of open.unsent.splice(0)) tell(open, show);
    },

    /** The person is done with "Saved", or has left it alone. */
    finish(event: CaptureEvent, action: unknown): void {
      const open = senderOf(event);
      if (open?.phase !== 'done') return;
      // First, while Windows still lets this app take the focus.
      if (action === 'open' && open.threadId !== undefined) {
        deps.openNote(`/threads/${open.threadId}`);
      }
      open.window.close();
    },

    /** A quit asks every page first (safe-quit.ts). Nothing here can save without being told to. */
    quitGuards(): QuitGuard[] {
      return windows.map((open) => {
        const holdsText = () =>
          open.typed && open.phase === 'writing' && open.access !== 'sign-in';
        return {
          save: async () => (holdsText() ? 'unsaved' : 'saved'),
          // It may have been saved or closed while the user answered for another window.
          ask: async () => !isAlive(open) || !holdsText() || confirmClose(open),
          release: () => {
            open.releasedUntil = Date.now() + RELEASED_MS;
          },
          mayHoldText: holdsText,
        };
      });
    },

    /** The connection may have changed. */
    refreshConnection(): void {
      const line = connectionLine(deps.connection());
      for (const open of windows) {
        if (open.formUrl === undefined || open.connection === line) continue;
        open.connection = line;
        tell(open, { type: 'connection', line });
      }
    },

    refreshTheme(): void {
      for (const open of windows) {
        if (open.formUrl === undefined) continue;
        tell(open, { type: 'theme', dark: deps.isDark() });
        deps.paint(open.window);
      }
    },

    /** It is known who is signed in now. */
    signedIn(): void {
      for (const open of windows) {
        if (open.access === 'sign-in') void afterSignIn(open);
      }
    },

    /** A page has opened the browser for a sign-in. */
    browserSignInStarted(sender: unknown): void {
      signingIn = windows.find((open) => open.window.webContents === sender);
    },

    /** The browser has sent the person back. Resolves to whether they are shown this window. */
    showBrowserSignIn(): boolean {
      if (!isAlive(signingIn)) return false;
      bringForward(signingIn);
      return true;
    },

    /** That sign-in did not finish. Returns whether this window shows its page about it. */
    retryBrowserSignIn(url: string): boolean {
      if (!isAlive(signingIn) || signingIn.access !== 'sign-in') return false;
      signingIn.load(url);
      return true;
    },

    /** That sign-in is done. Returns whether the person goes on here, not in the main window. */
    browserSignedIn(): boolean {
      const open = signingIn;
      signingIn = undefined;
      if (!isAlive(open)) return false;
      open.mainIsLoaded = true;
      if (open.access === 'sign-in') void afterSignIn(open);
      return true;
    },
  };
}
