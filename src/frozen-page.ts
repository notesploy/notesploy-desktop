// A page that hangs. Most recover by themselves within seconds, so nothing is said at first. But a
// closed window only hides, and would show the same frozen page again: then only the shell can
// help. Electron-free; main.ts passes the window and the message box in.

export interface FrozenPageContents {
  on(
    event: 'unresponsive' | 'responsive' | 'render-process-gone' | 'destroyed',
    listener: () => void,
  ): unknown;
  forcefullyCrashRenderer(): void;
}

export interface FrozenPageWindow {
  readonly webContents: FrozenPageContents;
  on(event: 'show' | 'restore', listener: () => void): unknown;
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
}

export interface FrozenPageBox {
  message: string;
  detail: string;
  buttons: string[];
  defaultId: number;
  cancelId: number;
  /** Closes the question when the page answers again. */
  signal: AbortSignal;
}

export interface FrozenPageDeps {
  window: FrozenPageWindow;
  /** Resolves to the index of the chosen button. */
  ask(box: FrozenPageBox): Promise<number>;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface FrozenPage {
  /** The user has asked for the window. If its page hangs, that is said at once. */
  windowOpened(): void;
}

export const QUIET_MS = 10_000;
export const ASK_AGAIN_MS = 30_000;
const RELOAD = 1;

export function watchForFrozenPage(deps: FrozenPageDeps): FrozenPage {
  const { window } = deps;
  const contents = window.webContents;
  let frozen = false;
  let timer: unknown;
  let question: AbortController | undefined;

  function stopTimer(): void {
    if (timer !== undefined) deps.clearTimeout(timer);
    timer = undefined;
  }

  function askLater(ms: number): void {
    stopTimer();
    timer = deps.setTimeout(() => {
      timer = undefined;
      askNow();
    }, ms);
  }

  // A hidden window is asked about once somebody opens it.
  const isSeen = () =>
    !window.isDestroyed() && window.isVisible() && !window.isMinimized();

  function askNow(): void {
    if (!frozen || question || !isSeen()) return;
    stopTimer();
    const asked = new AbortController();
    question = asked;
    const close = () => {
      if (question === asked) question = undefined;
    };
    void deps
      .ask({
        message: 'This page is not responding',
        detail:
          'You can wait, or reload it. If you reload, your last few words may not be saved.',
        buttons: ['Wait', 'Reload'],
        defaultId: 0,
        cancelId: 0,
        signal: asked.signal,
      })
      .then((choice) => {
        close();
        if (!frozen || window.isDestroyed()) return;
        // The page came back, which closed the question, and hangs once more by now.
        if (asked.signal.aborted) askLater(QUIET_MS);
        // load-recovery.ts then opens the same page again.
        else if (choice === RELOAD) contents.forcefullyCrashRenderer();
        else askLater(ASK_AGAIN_MS);
      }, close);
  }

  function over(): void {
    frozen = false;
    stopTimer();
    question?.abort();
  }

  contents.on('unresponsive', () => {
    if (frozen) return;
    frozen = true;
    askLater(QUIET_MS);
  });
  contents.on('responsive', over);
  contents.on('render-process-gone', over);
  contents.on('destroyed', over);
  window.on('show', askNow);
  window.on('restore', askNow);

  return { windowOpened: askNow };
}
