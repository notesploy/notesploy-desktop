import type { Choice, Deck, Question } from './review-deck';
import {
  parseReviewRequest,
  REVIEW_REQUEST_CHANNEL,
  REVIEW_VIEW_CHANNEL,
  reviewPageUrl,
  type ReviewView,
} from './review-page';

// Electron-free core of the window in which the user looks at the changes that need a decision, one
// after the other. main.ts makes the window itself. What the questions are, and what an answer
// does, is up to the deck (review-deck.ts).

// Without a sign of life from the page after this time, the caller asks in another way.
const READY_WITHIN_MS = 5_000;
// A click so soon after something new appeared was meant for what was there before.
const TOO_SOON_MS = 500;
// A change is gone for a moment while longer text of the same note is sent.
const GONE_FOR_MS = 3_000;

const WIDTH = 980;
const HEIGHT = 720;
export const REVIEW_MIN_SIZE = { minWidth: 380, minHeight: 420 };

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** In the middle of the screen, and never larger than it. */
export function reviewBounds(area: Bounds): Bounds {
  const width = Math.min(WIDTH, area.width);
  const height = Math.min(HEIGHT, area.height);
  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    width,
    height,
  };
}

export interface ReviewContents {
  loadURL(url: string): Promise<void>;
  send(channel: string, value: unknown): void;
  on(event: 'render-process-gone', listener: () => void): unknown;
}

export interface ReviewBrowserWindow {
  readonly webContents: ReviewContents;
  setTitle(title: string): void;
  isDestroyed(): boolean;
  isFocused(): boolean;
  destroy(): void;
  on(event: 'closed', listener: () => void): unknown;
}

type RequestListener = (
  event: {
    sender: unknown;
    senderFrame: { url: string; parent: unknown } | null;
  },
  value: unknown,
) => void;

export interface ReviewWindowDeps<W extends ReviewBrowserWindow> {
  /** Makes the window with review-preload.cjs, and does not show it yet. */
  createWindow(): W;
  /** Shows the window and gives it the focus. */
  show(window: W): void;
  /** Gives the frame of the window the colours of the app. */
  paint(window: W): void;
  ipcMain: { on(channel: string, listener: RequestListener): unknown };
  /** Rejects when the clipboard does not take it. */
  copyText(text: string): Promise<void>;
  isDark(): boolean;
  now(): number;
}

export interface ReviewWindow {
  /** Shows the deck. Resolves to false when there is no window to show it in. */
  open(deck: Deck): Promise<boolean>;
  /** The changes may be other ones now. */
  refresh(): void;
  /** Call when isDark() may have changed. */
  refreshTheme(): void;
  /** The texts belong to somebody who is signed out now. Says so if they did not ask for that. */
  signedOut(wasAsked: boolean): void;
  close(): void;
  isOpen(): boolean;
  isFocused(): boolean;
}

const SIGN_IN_AGAIN = 'Sign in to Notesploy again';

const nothingLeft = (heading: string, detail: string): Question => ({
  heading,
  detail,
  panes: [],
  buttons: [],
  leave: 'Close',
});

export function createReviewWindow<W extends ReviewBrowserWindow>(
  deps: ReviewWindowDeps<W>,
): ReviewWindow {
  let window: W | undefined;
  let pageUrl = '';
  // Resolved by the page's first message, or by the end of the window before that.
  let arrived: { promise: Promise<boolean>; settle(ok: boolean): void } = {
    promise: Promise.resolve(false),
    settle: () => {},
  };
  let isReady = false;

  let deck: Deck | undefined;
  // The question on the screen, and where it was in the list, in case it is no longer in it.
  let id: string | undefined;
  let index = 0;
  let question: Question | undefined;
  let step = 0;
  let version = 0;
  let shownAt = 0;
  let message = '';
  let busy = false;
  let goneTimer: NodeJS.Timeout | undefined;

  function sendView(): void {
    if (!window || !isReady || !question || !deck) return;
    const total = deck.ids().length;
    const view: ReviewView = {
      dark: deps.isDark(),
      step,
      version,
      question,
      position: {
        number: Math.min(index + 1, total),
        total: id === undefined ? 0 : total,
        unit: deck.unit,
      },
      message,
      busy,
    };
    window.webContents.send(REVIEW_VIEW_CHANNEL, view);
  }

  function put(content: Question, isNew: boolean): void {
    if (!isNew && JSON.stringify(content) === JSON.stringify(question)) return;
    question = content;
    version++;
    if (isNew) step++;
    shownAt = deps.now();
  }

  /** Shows the question at this place of the list, or that there are none any more. */
  async function goTo(place: number, said: string): Promise<void> {
    const from = deck;
    if (!from) return;
    clearTimeout(goneTimer);
    goneTimer = undefined;
    for (;;) {
      const ids = from.ids();
      if (ids.length === 0) {
        id = undefined;
        message = '';
        put(
          said === ''
            ? nothingLeft(
                'Nothing needs your attention now',
                'You can close this window.',
              )
            : nothingLeft('All done', said),
          true,
        );
        sendView();
        return;
      }
      const at = Math.max(0, Math.min(place, ids.length - 1));
      const content = await from.question(ids[at]);
      if (deck !== from) return;
      // Answered or replaced in this very moment.
      if (!content) continue;
      id = ids[at];
      index = at;
      message = said;
      put(content, true);
      sendView();
      return;
    }
  }

  /** The same question, with what may have changed about it. */
  async function lookAgain(): Promise<void> {
    const [from, current] = [deck, id];
    if (!from || current === undefined) return;
    const latest = from.latest(current);
    const content = latest && (await from.question(latest));
    if (deck !== from || id !== current) return;
    if (latest && content) {
      clearTimeout(goneTimer);
      goneTimer = undefined;
      if (latest !== current) {
        message = 'Your version has changed. Please have another look.';
      }
      id = latest;
      index = Math.max(0, from.ids().indexOf(latest));
      put(content, false);
      sendView();
      return;
    }
    goneTimer ??= setTimeout(() => {
      goneTimer = undefined;
      if (deck === from && id === current && !busy) void goTo(index, '');
    }, GONE_FOR_MS);
  }

  async function press(pressed: number, choice: Choice): Promise<void> {
    const [from, current] = [deck, id];
    const isOffered = question?.buttons.some((one) => one.choice === choice);
    const label = question?.buttons.find((one) => one.choice === choice);
    if (!from || current === undefined || !isOffered || busy) return;
    if (pressed !== version || deps.now() - shownAt < TOO_SOON_MS) return;
    busy = true;
    message = label?.busy ?? '';
    sendView();
    const outcome = await from.choose(current, choice).catch(() => ({
      done: false,
      said: 'This could not be finished. Nothing was removed.',
    }));
    // The window may show something else by now, or be gone. What was chosen is carried out.
    if (deck !== from || id !== current) return;
    busy = false;
    message = outcome.said ?? '';
    if (outcome.done) {
      await goTo(index, message);
      return;
    }
    sendView();
    await lookAgain();
  }

  async function copy(asked: number, pane: number): Promise<void> {
    const content = question?.panes[pane];
    if (!content || asked !== version || busy) return;
    const { label, text } = content;
    const copied = await deps.copyText(text).then(
      () => true,
      () => false,
    );
    if (busy) return;
    message = copied
      ? `${label} is on the clipboard.`
      : `${label} could not be copied. You can select the text and copy it yourself.`;
    sendView();
  }

  function forget(): void {
    clearTimeout(goneTimer);
    goneTimer = undefined;
    window = undefined;
    deck = undefined;
    id = undefined;
    question = undefined;
    isReady = false;
    busy = false;
    message = '';
    arrived.settle(false);
  }

  function close(): void {
    const open = window;
    forget();
    if (open && !open.isDestroyed()) open.destroy();
  }

  deps.ipcMain.on(REVIEW_REQUEST_CHANNEL, (event, value) => {
    // Only this window's own page, and only while it shows it.
    if (!window || event.sender !== window.webContents) return;
    if (event.senderFrame?.parent !== null) return;
    if (event.senderFrame.url !== pageUrl) return;
    const request = parseReviewRequest(value);
    switch (request?.type) {
      case 'ready':
        isReady = true;
        arrived.settle(true);
        sendView();
        break;
      case 'close':
        close();
        break;
      case 'step': {
        const place = index + request.by;
        const total = deck?.ids().length ?? 0;
        if (!busy && id !== undefined && place >= 0 && place < total) {
          void goTo(place, '');
        }
        break;
      }
      case 'press':
        void press(request.version, request.choice);
        break;
      case 'copy':
        void copy(request.version, request.pane);
        break;
    }
  });

  function createWindow(): W {
    const created = deps.createWindow();
    let settle = (_ok: boolean) => {};
    const promise = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => settle(false), READY_WITHIN_MS);
      settle = (ok) => {
        clearTimeout(timer);
        resolve(ok);
      };
    });
    arrived = { promise, settle: (ok) => settle(ok) };
    window = created;
    pageUrl = reviewPageUrl(deps.isDark());
    created.on('closed', () => {
      if (window === created) forget();
    });
    created.webContents.on('render-process-gone', () => {
      if (window === created) close();
    });
    void created.webContents.loadURL(pageUrl).catch(() => settle(false));
    return created;
  }

  return {
    async open(next) {
      if (window?.isDestroyed()) forget();
      const isSame = deck?.name === next.name && id !== undefined;
      try {
        const target = window ?? createWindow();
        if (!isSame) {
          deck = next;
          id = undefined;
          busy = false;
          target.setTitle(`${next.name} – Notesploy`);
          await goTo(0, '');
        }
        const isThere = await arrived.promise;
        if (window !== target) return isThere;
        if (!isThere) {
          close();
          return false;
        }
        if (isSame) await lookAgain();
        deps.show(target);
        return true;
      } catch {
        close();
        return false;
      }
    },
    refresh() {
      if (!window || busy) return;
      // Somebody has signed in again.
      if (question?.heading === SIGN_IN_AGAIN) void goTo(0, '');
      else void lookAgain();
    },
    refreshTheme() {
      if (!window) return;
      deps.paint(window);
      sendView();
    },
    signedOut(wasAsked) {
      if (!window) return;
      if (wasAsked) {
        close();
        return;
      }
      // Said already. The status comes again and again.
      if (id === undefined && question?.heading === SIGN_IN_AGAIN) return;
      clearTimeout(goneTimer);
      goneTimer = undefined;
      id = undefined;
      busy = false;
      message = '';
      put(
        nothingLeft(
          SIGN_IN_AGAIN,
          'Your changes are safe on this computer. You can decide about them after that.',
        ),
        true,
      );
      sendView();
    },
    close,
    isOpen: () => window !== undefined,
    isFocused: () => window?.isDestroyed() === false && window.isFocused(),
  };
}
