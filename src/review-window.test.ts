import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Deck, Outcome, Question } from './review-deck';
import {
  REVIEW_REQUEST_CHANNEL,
  REVIEW_VIEW_CHANNEL,
  type ReviewView,
} from './review-page';
import { createReviewWindow, reviewBounds } from './review-window';

class FakeContents extends EventEmitter {
  url = '';
  views: ReviewView[] = [];
  loadURL = vi.fn(async (url: string) => {
    this.url = url;
  });
  send = (channel: string, view: unknown) => {
    expect(channel).toBe(REVIEW_VIEW_CHANNEL);
    // What Electron does with it.
    this.views.push(structuredClone(view) as ReviewView);
  };
}

class FakeWindow extends EventEmitter {
  webContents = new FakeContents();
  title = '';
  gone = false;
  setTitle = (title: string) => {
    this.title = title;
  };
  isDestroyed = () => this.gone;
  isFocused = () => !this.gone;
  destroy = () => {
    this.gone = true;
    this.emit('closed');
  };
}

const question = (text: string): Question => ({
  heading: `About ${text}`,
  detail: 'Choose.',
  panes: [
    { label: 'Your version', note: 'n', text, copyLabel: 'c' },
    { label: 'The other version', note: 'n', text: 'other', copyLabel: 'c' },
  ],
  buttons: [
    { choice: 'mine', label: 'Keep mine', busy: 'Saving…' },
    { choice: 'other', label: 'Keep the other', busy: 'Checking…' },
  ],
  leave: 'Decide later',
});

/** Questions by id, answered by taking them away. */
function fakeDeck(items: Record<string, string>, name = 'Changes') {
  const renamed: Record<string, string> = {};
  const deck = {
    name,
    unit: 'change',
    items,
    renamed,
    ids: () => Object.keys(items),
    latest: (id: string) => (id in items ? id : renamed[id]),
    question: async (id: string) =>
      id in items ? question(items[id]) : undefined,
    choose: vi.fn(async (id: string): Promise<Outcome> => {
      delete items[id];
      return { done: true, said: `${id} is done.` };
    }),
  };
  return deck satisfies Deck;
}

let ipcMain: EventEmitter;
let windows: FakeWindow[];
let dark: boolean;
let copyText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;
let show: ReturnType<typeof vi.fn<(window: FakeWindow) => void>>;
let paint: ReturnType<typeof vi.fn<(window: FakeWindow) => void>>;
let review: ReturnType<typeof createReviewWindow>;

const settle = () => vi.advanceTimersByTimeAsync(0);
const last = () => {
  const view = windows.at(-1)?.webContents.views.at(-1);
  if (!view) throw new Error('Nothing is shown.');
  return view;
};

function send(value: unknown, frame: object = {}, window = windows.at(-1)) {
  const contents = window?.webContents;
  ipcMain.emit(
    REVIEW_REQUEST_CHANNEL,
    {
      sender: contents,
      senderFrame: { url: contents?.url, parent: null, ...frame },
    },
    value,
  );
}

/** Opens the deck and lets the page load. */
async function open(deck: Deck): Promise<boolean> {
  const opened = review.open(deck);
  await settle();
  send({ type: 'ready' });
  const result = await opened;
  await vi.advanceTimersByTimeAsync(1_000);
  return result;
}

async function press(choice: string, version = last().version) {
  send({ type: 'press', version, choice });
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers();
  ipcMain = new EventEmitter();
  windows = [];
  dark = false;
  copyText = vi.fn(async () => {});
  show = vi.fn();
  paint = vi.fn();
  review = createReviewWindow({
    createWindow: () => {
      const window = new FakeWindow();
      windows.push(window);
      return window;
    },
    show: (window) => show(window as FakeWindow),
    paint: (window) => paint(window as FakeWindow),
    ipcMain,
    copyText: (text) => copyText(text),
    isDark: () => dark,
    now: () => Date.now(),
  });
});
afterEach(() => vi.useRealTimers());

describe('opening', () => {
  it('shows the window once the page can show something', async () => {
    const opened = review.open(fakeDeck({ a: 'A', b: 'B' }));
    await settle();
    expect(show).not.toHaveBeenCalled();
    expect(windows[0].webContents.url).toMatch(/^data:text\/html/);
    // The texts are not part of the address.
    expect(decodeURIComponent(windows[0].webContents.url)).not.toContain(
      'About A',
    );
    send({ type: 'ready' });
    expect(await opened).toBe(true);
    expect(show).toHaveBeenCalledOnce();
    expect(review.isFocused()).toBe(true);
    expect(windows[0].title).toBe('Changes – Notesploy');
    expect(last()).toMatchObject({
      dark: false,
      question: { heading: 'About A' },
      position: { number: 1, total: 2, unit: 'change' },
      busy: false,
      message: '',
    });
  });

  it('comes back to the same question when it is asked for again', async () => {
    const items = { a: 'A', b: 'B' };
    await open(fakeDeck(items));
    send({ type: 'step', by: 1 });
    await settle();
    expect(await review.open(fakeDeck(items))).toBe(true);
    expect(windows).toHaveLength(1);
    expect(show).toHaveBeenCalledTimes(2);
    expect(last().question.heading).toBe('About B');
  });

  it('shows another kind of deck in the same window', async () => {
    await open(fakeDeck({ a: 'A' }));
    expect(await review.open(fakeDeck({ k: 'K' }, 'Versions'))).toBe(true);
    expect(windows).toHaveLength(1);
    expect(last().question.heading).toBe('About K');
    expect(windows[0].title).toBe('Versions – Notesploy');
  });

  it('says so when the page does not come', async () => {
    const opened = review.open(fakeDeck({ a: 'A' }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await opened).toBe(false);
    expect(windows[0].gone).toBe(true);
    expect(show).not.toHaveBeenCalled();
    // The next time may be better.
    expect(await open(fakeDeck({ a: 'A' }))).toBe(true);
    expect(windows).toHaveLength(2);
  });

  it('says so when the page crashes or there is no window at all', async () => {
    const opened = review.open(fakeDeck({ a: 'A' }));
    await settle();
    windows[0].webContents.emit('render-process-gone');
    expect(await opened).toBe(false);
    expect(windows[0].gone).toBe(true);

    const broken = createReviewWindow({
      createWindow: () => {
        throw new Error('no window');
      },
      show,
      paint,
      ipcMain,
      copyText,
      isDark: () => dark,
      now: () => Date.now(),
    });
    expect(await broken.open(fakeDeck({ a: 'A' }))).toBe(false);
  });

  it('shows the question again after a reload', async () => {
    await open(fakeDeck({ a: 'A' }));
    const { views } = windows[0].webContents;
    const before = views.length;
    send({ type: 'ready' });
    expect(views).toHaveLength(before + 1);
    expect(views.at(-1)).toEqual(views.at(-2));
  });
});

describe('reviewBounds', () => {
  it('fits on the screen it opens on', () => {
    expect(reviewBounds({ x: 1920, y: 0, width: 1920, height: 1040 })).toEqual({
      x: 2390,
      y: 160,
      width: 980,
      height: 720,
    });
    const small = { x: 0, y: 25, width: 800, height: 575 };
    expect(reviewBounds(small)).toEqual(small);
  });
});

describe('who may ask', () => {
  it('listens to nobody but its own page', async () => {
    const deck = fakeDeck({ a: 'A' });
    await open(deck);
    const request = { type: 'press', version: last().version, choice: 'mine' };
    const page = windows[0].webContents;
    const strangers = [
      { sender: new FakeContents(), senderFrame: { url: page.url } },
      { sender: page, senderFrame: null },
      { sender: page, senderFrame: { url: page.url, parent: {} } },
      {
        sender: page,
        senderFrame: { url: 'https://app.notesploy.com/', parent: null },
      },
      { sender: page, senderFrame: { url: 'data:text/html,x', parent: null } },
    ];
    for (const stranger of strangers) {
      ipcMain.emit(REVIEW_REQUEST_CHANNEL, stranger, request);
    }
    for (const value of [null, 'press', { type: 'press' }, { type: 'x' }]) {
      send(value);
    }
    await press('remove');
    expect(deck.choose).not.toHaveBeenCalled();
    await press('mine');
    expect(deck.choose).toHaveBeenCalledExactlyOnceWith('a', 'mine');
  });
});

describe('choosing', () => {
  it('goes on with the next one, then says what became of the last one', async () => {
    const deck = fakeDeck({ a: 'A', b: 'B', c: 'C' });
    await open(deck);
    send({ type: 'step', by: 1 });
    await vi.advanceTimersByTimeAsync(1_000);
    const { step } = last();
    await press('mine');
    expect(last()).toMatchObject({
      step: step + 1,
      question: { heading: 'About C' },
      position: { number: 2, total: 2 },
      message: 'b is done.',
      busy: false,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    await press('mine');
    expect(last().question.heading).toBe('About A');
    await vi.advanceTimersByTimeAsync(1_000);
    await press('other');
    expect(last()).toMatchObject({
      question: {
        heading: 'All done',
        detail: 'a is done.',
        panes: [],
        buttons: [],
        leave: 'Close',
      },
      position: { total: 0 },
    });
    expect(windows[0].gone).toBe(false);
    send({ type: 'close' });
    expect(windows[0].gone).toBe(true);
    expect(review.isOpen()).toBe(false);
  });

  it('takes one answer at a time and says that it is working', async () => {
    const deck = fakeDeck({ a: 'A', b: 'B' });
    let finish = (_outcome: Outcome) => {};
    deck.choose.mockImplementation(
      () => new Promise((resolve) => (finish = resolve)),
    );
    await open(deck);
    await press('mine');
    expect(last()).toMatchObject({ busy: true, message: 'Saving…' });
    await press('other');
    send({ type: 'step', by: 1 });
    await settle();
    expect(deck.choose).toHaveBeenCalledOnce();
    finish({ done: false, said: 'Not now.' });
    await settle();
    expect(last()).toMatchObject({
      busy: false,
      message: 'Not now.',
      question: { heading: 'About A' },
    });
  });

  it('does not take the second half of a double click for the next answer', async () => {
    const deck = fakeDeck({ a: 'A', b: 'B' });
    await open(deck);
    await press('mine');
    await vi.advanceTimersByTimeAsync(200);
    await press('mine');
    expect(deck.choose).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(500);
    await press('mine');
    expect(deck.choose).toHaveBeenCalledTimes(2);
  });

  it('counts an answer only for what was on the screen', async () => {
    const deck = fakeDeck({ a: 'A' });
    await open(deck);
    const { version, step } = last();
    deck.items.a = 'A, longer';
    review.refresh();
    await vi.advanceTimersByTimeAsync(1_000);
    // The same question, so the focus stays where it is.
    expect(last()).toMatchObject({ version: version + 1, step });
    await press('mine', version);
    expect(deck.choose).not.toHaveBeenCalled();
  });

  it('asks again with the newer version, and says why', async () => {
    const deck = fakeDeck({ a: 'A' });
    deck.choose.mockImplementation(async () => {
      deck.items.a = 'A 2';
      return { done: false, said: 'There is a newer version now.' };
    });
    await open(deck);
    await press('mine');
    expect(last()).toMatchObject({
      busy: false,
      message: 'There is a newer version now.',
      question: { heading: 'About A 2' },
    });
  });

  it('removes nothing when something goes wrong', async () => {
    const deck = fakeDeck({ a: 'A' });
    deck.choose.mockRejectedValue(new Error('ENOSPC'));
    await open(deck);
    await press('mine');
    expect(last()).toMatchObject({
      busy: false,
      message: 'This could not be finished. Nothing was removed.',
      question: { heading: 'About A' },
    });
  });

  it('can be closed while it works', async () => {
    const deck = fakeDeck({ a: 'A' });
    let finish = (_outcome: Outcome) => {};
    deck.choose.mockImplementation(
      () => new Promise((resolve) => (finish = resolve)),
    );
    await open(deck);
    await press('mine');
    windows[0].destroy();
    finish({ done: true });
    await settle();
    expect(review.isOpen()).toBe(false);
    expect(await open(deck)).toBe(true);
    expect(last().busy).toBe(false);
  });
});

describe('changes from outside', () => {
  it('follows the note when the user goes on writing in it', async () => {
    const deck = fakeDeck({ a: 'A', b: 'B' });
    await open(deck);
    const { step } = last();
    delete deck.items.a;
    review.refresh();
    await vi.advanceTimersByTimeAsync(1_000);
    // It is on its way to the server for a moment.
    expect(last().question.heading).toBe('About A');
    deck.items.a2 = 'A, longer';
    deck.renamed.a = 'a2';
    review.refresh();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(last()).toMatchObject({
      step,
      question: { heading: 'About A, longer' },
      position: { number: 2, total: 2 },
      message: 'Your version has changed. Please have another look.',
    });
  });

  it('goes on when the question has gone for good', async () => {
    const deck = fakeDeck({ a: 'A', b: 'B' });
    await open(deck);
    delete deck.items.a;
    review.refresh();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(last().question.heading).toBe('About B');
    delete deck.items.b;
    review.refresh();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(last().question.heading).toBe('Nothing needs your attention now');
  });

  it('counts new ones without leaving the one on the screen', async () => {
    const deck = fakeDeck({ a: 'A' });
    await open(deck);
    const { version } = last();
    deck.items.b = 'B';
    review.refresh();
    await settle();
    expect(last()).toMatchObject({ version, position: { total: 2 } });
  });

  it('follows the colours of the app', async () => {
    await open(fakeDeck({ a: 'A' }));
    const { version } = last();
    dark = true;
    review.refreshTheme();
    expect(last()).toMatchObject({ dark: true, version });
    expect(paint).toHaveBeenCalledExactlyOnceWith(windows[0]);
  });

  it('goes on with the questions after the next sign-in', async () => {
    const deck = fakeDeck({ a: 'A', b: 'B' });
    await open(deck);
    // While nobody is signed in there are no questions, and the status comes several times.
    deck.items = {};
    const ids = deck.ids;
    deck.ids = () => [];
    review.signedOut(false);
    const { version } = last();
    review.signedOut(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(last()).toMatchObject({
      version,
      question: { heading: 'Sign in to Notesploy again' },
    });
    deck.ids = ids;
    review.refresh();
    await settle();
    expect(last().question.heading).toBe('About A');
  });

  it('shows no text any more once its owner is signed out', async () => {
    await open(fakeDeck({ a: 'A' }));
    review.signedOut(false);
    expect(last().question).toMatchObject({
      heading: 'Sign in to Notesploy again',
      panes: [],
    });
    review.signedOut(true);
    expect(windows[0].gone).toBe(true);
    review.signedOut(false);
    expect(windows).toHaveLength(1);
  });
});

describe('copying', () => {
  it('copies one version and says which', async () => {
    await open(fakeDeck({ a: 'A' }));
    const { version } = last();
    send({ type: 'copy', version, pane: 1 });
    await settle();
    expect(copyText).toHaveBeenCalledExactlyOnceWith('other');
    expect(last()).toMatchObject({
      version,
      message: 'The other version is on the clipboard.',
    });
    send({ type: 'copy', version: version - 1, pane: 0 });
    await settle();
    expect(copyText).toHaveBeenCalledOnce();
  });

  it('says so when it could not', async () => {
    copyText.mockRejectedValue(new Error('locked'));
    await open(fakeDeck({ a: 'A' }));
    send({ type: 'copy', version: last().version, pane: 0 });
    await settle();
    expect(last().message).toContain('Your version could not be copied.');
  });
});
