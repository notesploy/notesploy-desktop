import type { SaveResult } from './page-scripts';

// Electron-free core of what happens when a page with unsaved text is about to go. Electron would
// refuse to leave it and say nothing. Here the page saves first, and then what was asked for is
// done again. The user is asked only when the text could not be saved.

export interface GuardedWindow {
  on(
    event: 'close',
    listener: (event: { readonly defaultPrevented: boolean }) => void,
  ): unknown;
  isDestroyed(): boolean;
  close(): void;
  destroy(): void;
}

export interface GuardedPage {
  /** Here preventDefault() means: leave the page in any case. */
  on(
    event: 'will-prevent-unload',
    listener: (event: { preventDefault(): void }) => void,
  ): unknown;
  on(
    event: 'did-navigate' | 'did-navigate-in-page',
    listener: () => void,
  ): unknown;
  on(
    event: 'before-input-event',
    listener: (event: unknown, input: { type: string }) => void,
  ): unknown;
}

export interface UnsavedGuardDeps {
  window: GuardedWindow;
  page: GuardedPage;
  /** Has the page save. Answers within a few seconds, whatever the page does. */
  save(): Promise<SaveResult>;
  /** The text could not be saved. True when the user wants to leave all the same. */
  ask(): Promise<boolean>;
  /** Starts the load again that the app is waiting for, if there is one. */
  loading(): (() => void) | undefined;
  /** Has the page do again what it wanted by itself, such as following a link. */
  leaveAgain(): void;
  quit: {
    /** All pages were saved, and the windows are closing. */
    isLeaving(): boolean;
    again(): void;
    stay(): void;
  };
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
}

export interface UnsavedGuard {
  save(): Promise<SaveResult>;
  ask(): Promise<boolean>;
  /** The page may go now, saved or not. */
  release(): void;
  /** Runs something that leaves the page, and runs it again if the page had to save first. */
  leave(action: () => void): void;
  /** Whether there may be text that is not saved. For when there is no time to ask the page. */
  mayHoldText(): boolean;
}

const RELEASED_MS = 10_000;
const ACTION_MS = 10_000;
/** A page refuses again when something was typed meanwhile. If it goes on, it does not save. */
const SAVED_AGAIN_MS = 5_000;
const MAX_SAVED_AGAIN = 3;
export const TYPED_LATELY_MS = 60_000;

export function createUnsavedGuard(deps: UnsavedGuardDeps): UnsavedGuard {
  const { window, page, quit, now } = deps;
  let closeEvent: { readonly defaultPrevented: boolean } | undefined;
  let action: { run(): void; until: number } | undefined;
  // What to do once the page may go. Whatever was asked for last counts.
  let next: (() => void) | undefined;
  let releasedUntil = 0;
  let savedAt = -Infinity;
  let savedAgain = 0;
  let typedAt = -Infinity;
  let isWatchingTyping = false;
  // What the page last said about itself.
  let isUnsaved = false;
  let saving: Promise<SaveResult> | undefined;
  let asking: Promise<boolean> | undefined;

  // Neither may ever fail: the app could not quit any more. A window that is gone has nothing left.
  const save = () =>
    (saving ??= deps
      .save()
      .catch((): SaveResult => 'silent')
      .then((result) => {
        isUnsaved = result === 'unsaved';
        saving = undefined;
        return result;
      }));
  const ask = () =>
    (asking ??= deps
      .ask()
      .catch(() => true)
      .finally(() => {
        asking = undefined;
      }));
  const release = () => {
    releasedUntil = now() + RELEASED_MS;
  };

  /** What the page has just refused to be left for. */
  function refused(): () => void {
    const isClosing = closeEvent !== undefined && !closeEvent.defaultPrevented;
    const wanted = action && now() < action.until ? action.run : undefined;
    closeEvent = undefined;
    action = undefined;
    if (quit.isLeaving()) return () => quit.again();
    if (isClosing) return () => window.close();
    return wanted ?? deps.loading() ?? (() => deps.leaveAgain());
  }

  async function mayLeave(): Promise<boolean> {
    const result = await save();
    if (result === 'saved') {
      savedAgain = now() - savedAt < SAVED_AGAIN_MS ? savedAgain + 1 : 0;
      savedAt = now();
      // Not released: it may have more by now, and then this starts again.
      if (savedAgain < MAX_SAVED_AGAIN) return true;
    }
    if (result !== 'silent' && !(await ask())) return false;
    release();
    return true;
  }

  async function saveAndGo(): Promise<void> {
    const may = await mayLeave();
    const go = next;
    next = undefined;
    if (window.isDestroyed()) return;
    if (may) go?.();
    else quit.stay();
  }

  // The page saves while the user types. Whether that has worked is found out when they rest, so
  // that it is known if the computer is shut down later.
  function checkAfterTyping(ms: number): void {
    isWatchingTyping = true;
    deps.setTimeout(() => {
      isWatchingTyping = false;
      if (window.isDestroyed()) return;
      const left = typedAt + TYPED_LATELY_MS - now();
      if (left > 0) checkAfterTyping(left);
      else if (typedAt > -Infinity) void save();
    }, ms);
  }

  window.on('close', (event) => {
    closeEvent = event;
  });
  page.on('will-prevent-unload', (event) => {
    if (now() < releasedUntil) {
      event.preventDefault();
      return;
    }
    const isBusy = next !== undefined;
    next = refused();
    if (!isBusy) void saveAndGo();
  });
  const newPage = () => {
    action = undefined;
    releasedUntil = 0;
  };
  page.on('did-navigate', () => {
    newPage();
    typedAt = -Infinity;
    isUnsaved = false;
  });
  page.on('did-navigate-in-page', newPage);
  page.on('before-input-event', (_event, { type }) => {
    if (type !== 'keyDown') return;
    typedAt = now();
    if (!isWatchingTyping) checkAfterTyping(TYPED_LATELY_MS);
  });

  return {
    save,
    ask,
    release,
    leave(run) {
      action = { run, until: now() + ACTION_MS };
      run();
    },
    mayHoldText: () =>
      isUnsaved || asking !== undefined || now() - typedAt < TYPED_LATELY_MS,
  };
}

/** How long a page may take to say whether its window can close. */
export const HUNG_AFTER_MS = 3_000;

/**
 * A page that hangs never answers whether it may be closed, and would keep its window, and with it
 * the whole app, open. For every window, guarded or not.
 */
export function closeEvenIfHung(
  { window, page }: Pick<UnsavedGuardDeps, 'window' | 'page'>,
  setTimeout: (callback: () => void, ms: number) => unknown,
): void {
  let waiting = 0;
  page.on('will-prevent-unload', () => {
    waiting = 0;
  });
  let count = 0;
  window.on('close', (event) => {
    const mine = ++count;
    waiting = mine;
    setTimeout(() => {
      // Another listener may have kept the window open.
      if (waiting !== mine || event.defaultPrevented) return;
      if (!window.isDestroyed()) window.destroy();
    }, HUNG_AFTER_MS);
  });
}
