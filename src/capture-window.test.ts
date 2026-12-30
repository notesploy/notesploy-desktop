import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CaptureStart } from './capture-clipboard';
import { LINK_ONLY_HELPS, SITE_ROOT_MESSAGE } from './capture-input';
import {
  CAPTURE_SHOW_CHANNEL,
  NOT_KEPT,
  type CaptureConnection,
} from './capture-page';
import {
  createCaptureWindow,
  NOT_ADDED_NOTICE,
  SIGNED_OUT,
  SIGN_IN_PATH,
  type CaptureWindow,
} from './capture-window';
import type { CaptureAccess, CaptureResult } from './offline/capture-results';
import { NOT_ACCEPTED, OUT_OF_NOTES } from './offline/sender';
import type { Rect } from './window-state';

const APP = 'https://app.notesploy.com';
const LINK = 'https://example.com/a';
const PASSAGE = 'A passage that is long enough to keep.';
const THREAD = '6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f';

/** As much of a BrowserWindow as the controller uses. */
class FakeWindow extends EventEmitter {
  readonly webContents = Object.assign(new EventEmitter(), {
    send: vi.fn(),
  });
  /** Everything loaded in it, in order. */
  readonly loaded: string[] = [];
  readonly calls: string[] = [];
  isGone = false;
  isShown = false;
  isOnTop = false;
  /** The page holds text of the user's own (its beforeunload). */
  isUnsaved = false;

  constructor(public bounds: Rect) {
    super();
  }

  get url(): string {
    return this.loaded.at(-1) ?? '';
  }
  /** What the form was opened with. */
  get text(): string | undefined {
    const page = decodeURIComponent(this.url);
    return /<textarea[^>]*>\n([^]*)<\/textarea>/.exec(page)?.[1];
  }
  /** What the form has been told since. */
  get told() {
    return this.webContents.send.mock.calls.map(([channel, show]) => {
      expect(channel).toBe(CAPTURE_SHOW_CHANNEL);
      return show;
    });
  }

  isDestroyed = () => this.isGone;
  isMinimized = () => false;
  restore = () => {};
  show = () => {
    this.isShown = true;
    this.calls.push('show');
  };
  showInactive = () => {
    this.isShown = true;
    this.calls.push('showInactive');
  };
  hide = () => {
    this.isShown = false;
    this.calls.push('hide');
  };
  focus = () => void this.calls.push('focus');
  getNormalBounds = () => this.bounds;
  setBounds = (bounds: Rect) => void (this.bounds = bounds);
  setAlwaysOnTop = (flag: boolean) => void (this.isOnTop = flag);

  /** In Electron, 'close' comes before the page is asked. */
  close = () => {
    let isPrevented = false;
    this.emit('close', { preventDefault: () => (isPrevented = true) });
    if (isPrevented) return;
    if (this.isUnsaved) {
      // Here it means that the page may go all the same.
      const event = { preventDefault: () => (isPrevented = true) };
      this.webContents.emit('will-prevent-unload', event);
      if (!isPrevented) return;
    }
    this.destroy();
  };
  destroy = () => {
    if (this.isGone) return;
    this.isGone = true;
    this.emit('closed');
  };

  press(key: string, details: object = {}) {
    const event = { preventDefault: vi.fn() };
    this.webContents.emit('before-input-event', event, {
      type: 'keyDown',
      key,
      control: false,
      meta: false,
      isComposing: false,
      isAutoRepeat: false,
      ...details,
    });
    return event.preventDefault.mock.calls.length > 0;
  }
  /** A page of the web app is on screen. */
  goTo(path: string) {
    this.webContents.emit('did-navigate', {}, APP + path);
  }
  /** The web app goes to another page by itself. */
  moveTo(path: string) {
    this.webContents.emit('did-navigate-in-page', {}, APP + path, true);
  }
}

function setup() {
  const windows: FakeWindow[] = [];
  const answers: ((result: CaptureResult) => void)[] = [];
  const world = {
    clipboard: { text: LINK } as CaptureStart,
    canCapture: true,
    access: 'form' as CaptureAccess,
    connection: 'online' as CaptureConnection,
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    zoom: 1,
    size: undefined as string | undefined,
    isDark: false,
    isQuitting: false,
    /** Resolves the question about unsaved text. */
    answerClose: (_isClosing: boolean) => {},
  };
  const deps = {
    readClipboard: vi.fn(async () => world.clipboard),
    capture: vi.fn(
      (_input: object, _isOpen: () => boolean) =>
        new Promise<CaptureResult>((resolve) => answers.push(resolve)),
    ),
    confirmClose: vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          world.answerClose = resolve;
        }),
    ),
    quit: vi.fn(),
    openNote: vi.fn(),
    savedByPage: vi.fn(),
    refreshMainWindow: vi.fn(),
    notify: vi.fn(),
    onCaptureSaved: vi.fn(),
    onClosed: vi.fn(),
    paint: vi.fn(),
    log: vi.fn(),
  };
  const recoveries: (() => string | undefined)[] = [];
  const capture = createCaptureWindow<FakeWindow & CaptureWindow>({
    ...deps,
    appOrigin: APP,
    isMac: false,
    canCapture: () => world.canCapture,
    access: async () => world.access,
    connection: () => world.connection,
    createWindow(bounds, { recover }) {
      const window = new FakeWindow(bounds);
      windows.push(window);
      recoveries.push(recover);
      return {
        window: window as FakeWindow & CaptureWindow,
        load: (url) => void window.loaded.push(url),
      };
    },
    showWhenReady: (window) => window.show(),
    workArea: () => world.workArea,
    zoom: () => world.zoom,
    readSize: () => world.size,
    writeSize: (size) => (world.size = size),
    isDark: () => world.isDark,
    isQuitting: () => world.isQuitting,
    cancelQuit: () => (world.isQuitting = false),
  });
  const settle = () => vi.advanceTimersByTimeAsync(0);
  /** A message from the form that a window shows. */
  const from = (window: FakeWindow, url = window.url) => ({
    sender: window.webContents as unknown,
    senderFrame: { url, parent: null },
  });
  return {
    ...deps,
    capture,
    captured: deps.capture,
    world,
    windows,
    recoveries,
    from,
    settle,
    /** Presses the shortcut. */
    async press(text?: string) {
      if (text !== undefined) world.clipboard = { text };
      await capture.start();
      return windows.at(-1)!;
    },
    /** The same, until the form is on screen and listens. */
    async open(text = LINK) {
      world.clipboard = { text };
      await capture.start();
      const window = windows.at(-1)!;
      window.webContents.emit('did-navigate', {}, window.url);
      capture.typed(from(window), false);
      return window;
    },
    async type(window: FakeWindow) {
      window.isUnsaved = true;
      capture.typed(from(window), true);
    },
    async save(window: FakeWindow, text = LINK, linkOnly = false) {
      window.isUnsaved = false;
      const reply = capture.save(from(window), { text, linkOnly });
      await settle();
      return reply;
    },
    /** Saves, and answers for the server. */
    async saveAs(window: FakeWindow, result: CaptureResult, text = LINK) {
      window.isUnsaved = false;
      const reply = capture.save(from(window), { text });
      await settle();
      answers.shift()?.(result);
      return reply;
    },
    async answer(result: CaptureResult) {
      answers.shift()?.(result);
      await settle();
    },
  };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('opening', () => {
  it('shows the shell’s own form at once, and tells nobody what was copied', async () => {
    const { press, windows } = setup();
    const window = await press(PASSAGE);
    expect(windows).toHaveLength(1);
    expect(window.url.startsWith('data:text/html')).toBe(true);
    expect(window.text).toBe(PASSAGE);
    expect(window.isShown).toBe(true);
    expect(window.isOnTop).toBe(true);
  });

  it('is the same form without a connection, which says so', async () => {
    const { press, world } = setup();
    world.connection = 'offline';
    const window = await press();
    expect(window.text).toBe(LINK);
    expect(decodeURIComponent(window.url)).toContain('You’re offline.');
  });

  it('makes one window, however long the keys are held', async () => {
    const { capture, windows } = setup();
    await Promise.all([capture.start(), capture.start(), capture.start()]);
    await capture.start();
    expect(windows).toHaveLength(1);
  });

  it('does not wait for a slow clipboard', async () => {
    const { capture, windows, from, readClipboard } = setup();
    let answer: (start: CaptureStart) => void = () => {};
    readClipboard.mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)),
    );
    const started = capture.start();
    await vi.advanceTimersByTimeAsync(300);
    await started;
    const [window] = windows;
    expect(window.text).toBe('');
    // It answers before the form listens. The form still gets it.
    answer({ text: LINK });
    await vi.advanceTimersByTimeAsync(0);
    expect(window.told).toEqual([]);
    capture.typed(from(window), false);
    expect(window.told).toEqual([{ type: 'start', start: { text: LINK } }]);
  });

  it('takes a link from outside the clipboard, too', async () => {
    const { capture, windows, readClipboard } = setup();
    await capture.startWith(` ${LINK} `);
    expect(windows[0].text).toBe(LINK);
    expect(readClipboard).not.toHaveBeenCalled();
  });

  it('is as large as the user has made the form, on the screen in use', async () => {
    const { open, world } = setup();
    const first = await open();
    expect(first.bounds).toMatchObject({ x: 700, width: 520, height: 320 });
    first.close();
    expect(world.size).toBeUndefined();

    const second = await open();
    second.bounds = { x: 5, y: 5, width: 640, height: 400 };
    second.close();
    world.workArea = { x: 1920, y: 0, width: 1920, height: 1040 };
    const third = await open();
    expect(third.bounds).toEqual({ x: 2560, y: 208, width: 640, height: 400 });
  });

  it('uses the user’s zoom, up to 200%', async () => {
    const { open, world } = setup();
    world.zoom = 3;
    const window = await open();
    expect(window.bounds.width).toBe(1040);
  });
});

describe('a second press', () => {
  it('brings what was copied since', async () => {
    const { open, press, windows } = setup();
    const window = await open();
    await press(`${LINK}/b`);
    expect(windows).toHaveLength(1);
    expect(window.told).toEqual([
      { type: 'start', start: { text: `${LINK}/b` } },
    ]);
    expect(window.calls.slice(-2)).toEqual(['show', 'focus']);
    // Nothing new: the form stays as it is.
    await press();
    expect(window.told).toHaveLength(1);
  });

  it('keeps text that was typed, and says that nothing was added', async () => {
    const { open, press, type } = setup();
    const window = await open();
    await type(window);
    await press();
    expect(window.told).toEqual([]);
    await press('');
    expect(window.told).toEqual([]);
    await press(`${LINK}/b`);
    expect(window.told).toEqual([{ type: 'notice', text: NOT_ADDED_NOTICE }]);
    expect(window.loaded).toHaveLength(1);
  });

  it('comes to the screen in use', async () => {
    const { open, press, world } = setup();
    const window = await open();
    world.workArea = { x: 1920, y: 0, width: 1920, height: 1040 };
    await press();
    expect(window.bounds.x).toBe(2620);
  });

  it('starts over after a save', async () => {
    const { open, press, saveAs } = setup();
    const window = await open();
    await saveAs(window, { state: 'saved', threadId: THREAD });
    await press();
    expect(window.told).toEqual([{ type: 'start', start: { text: LINK } }]);
  });

  it('opens a new form while the first one is still saving', async () => {
    const { open, press, save, answer, windows, onCaptureSaved } = setup();
    const first = await open();
    void save(first);
    await vi.advanceTimersByTimeAsync(0);
    const second = await press(PASSAGE);
    expect(windows).toHaveLength(2);
    expect(first.isShown).toBe(false);
    expect(second.text).toBe(PASSAGE);
    await answer({ state: 'saved', threadId: THREAD });
    expect(first.isGone).toBe(true);
    expect(second.isGone).toBe(false);
    expect(onCaptureSaved).toHaveBeenCalledOnce();
  });
});

describe('saving', () => {
  it('says "saved" once the server has it, and opens the note', async () => {
    const { capture, open, saveAs, from, openNote, captured, onCaptureSaved } =
      setup();
    const window = await open();
    const reply = await saveAs(window, { state: 'saved', threadId: THREAD });
    expect(captured.mock.calls[0][0]).toEqual({
      mode: 'note',
      body: { sourceUrl: LINK },
    });
    expect(reply).toEqual({
      state: 'saved',
      title: 'Saved',
      text: 'Your notes are being prepared.',
      canOpen: true,
    });
    capture.finish(from(window), 'open');
    expect(openNote).toHaveBeenCalledWith(`/threads/${THREAD}`);
    expect(window.isGone).toBe(true);
    // Whatever is offered then does not cover the form.
    expect(onCaptureSaved).toHaveBeenCalledOnce();
  });

  it('opens nothing that is not a note', async () => {
    const { capture, open, saveAs, from, openNote } = setup();
    const window = await open();
    const result = { state: 'saved', threadId: '../settings' } as const;
    expect(await saveAs(window, result)).toMatchObject({ canOpen: false });
    capture.finish(from(window), 'open');
    expect(openNote).not.toHaveBeenCalled();
  });

  it.each([
    ['offline', 'It goes to your Library when you’re back online.'],
    ['unreachable', 'It goes to your Library when Notesploy can be reached.'],
    ['online', 'It goes to your Library in a few minutes.'],
  ] as const)('says where it is while it waits (%s)', async (state, text) => {
    const { open, saveAs, world } = setup();
    const window = await open();
    world.connection = state;
    expect(await saveAs(window, { state: 'waiting' })).toEqual({
      state: 'saved',
      title: 'Saved on this computer',
      text,
      canOpen: false,
    });
  });

  it('checks the text before anything is sent', async () => {
    const { open, save, captured } = setup();
    const window = await open();
    expect(await save(window, 'https://example.com')).toEqual({
      state: 'refused',
      message: `${SITE_ROOT_MESSAGE} ${LINK_ONLY_HELPS}`,
    });
    expect(captured).not.toHaveBeenCalled();
  });

  it('gives the reason of the server in the form, and what still works', async () => {
    const { open, saveAs, onCaptureSaved } = setup();
    const window = await open();
    const refusal = async (reason: string, text?: string) => {
      const reply = await saveAs(window, { state: 'refused', reason }, text);
      return reply.state === 'refused' ? reply.message : undefined;
    };
    const limit = `${OUT_OF_NOTES} They come back on the 1st.`;
    expect(await refusal(OUT_OF_NOTES)).toBe(`${limit} ${LINK_ONLY_HELPS}`);
    expect(await refusal(OUT_OF_NOTES, PASSAGE)).toBe(limit);
    expect(await refusal(NOT_ACCEPTED)).toBe(
      `${NOT_ACCEPTED} Your text is still here.`,
    );
    window.close();
    expect(onCaptureSaved).not.toHaveBeenCalled();
  });

  it('never says "saved" when it could not be stored', async () => {
    const { open, save, captured } = setup();
    captured.mockRejectedValueOnce(new Error('ENOSPC'));
    expect(await save(await open())).toEqual({
      state: 'refused',
      message: NOT_KEPT,
    });
  });

  it.each([
    ['offline', 'You’re offline, and Notesploy can’t check who is signed in.'],
    ['online', 'Notesploy can’t check who is signed in right now.'],
  ] as const)(
    'keeps the text while nobody can say who is signed in (%s)',
    async (connection, said) => {
      const { open, save, world, captured } = setup();
      const window = await open();
      Object.assign(world, { canCapture: false, access: 'form', connection });
      const reply = await save(window, PASSAGE);
      expect(reply).toEqual({
        state: 'refused',
        message: expect.stringContaining(said),
      });
      expect(captured).not.toHaveBeenCalled();
      expect(window.isGone).toBe(false);
    },
  );

  it('says so when the session has ended meanwhile', async () => {
    const { open, save, world, captured } = setup();
    const window = await open();
    world.canCapture = false;
    world.access = 'sign-in';
    const refused = { state: 'refused', message: SIGNED_OUT };
    expect(await save(window)).toEqual(refused);
    world.access = 'page';
    expect(await save(window)).toEqual({ ...refused, message: NOT_KEPT });
    expect(captured).not.toHaveBeenCalled();
  });

  it('listens to nobody but its own form', async () => {
    const { capture, open, from, captured, settle } = setup();
    const window = await open();
    const value = { text: LINK, linkOnly: false };
    const strangers = [
      from(window, `${APP}/share`),
      from(window, 'data:text/html,another'),
      { ...from(window), sender: {} },
      { ...from(window), senderFrame: null },
      { ...from(window), senderFrame: { url: window.url, parent: {} } },
    ];
    for (const event of strangers) {
      expect(await capture.save(event, value)).toMatchObject({
        state: 'refused',
      });
      capture.finish(event, 'close');
      capture.typed(event, true);
    }
    await settle();
    expect(captured).not.toHaveBeenCalled();
    expect(window.isGone).toBe(false);
  });
});

describe('closing', () => {
  it('needs only Escape', async () => {
    const { open } = setup();
    const window = await open();
    expect(window.press('Escape', { isComposing: true })).toBe(false);
    expect(window.isGone).toBe(false);
    expect(window.press('Escape')).toBe(true);
    expect(window.isGone).toBe(true);
  });

  it('asks before text is lost, once and without holding up the app', async () => {
    const { open, type, settle, world, confirmClose } = setup();
    const window = await open();
    await type(window);
    window.press('Escape');
    window.press('Escape', { isAutoRepeat: true });
    window.close();
    expect(confirmClose).toHaveBeenCalledOnce();
    world.answerClose(false);
    await settle();
    expect(window.isGone).toBe(false);

    window.close();
    world.answerClose(true);
    await settle();
    expect(window.isGone).toBe(true);
  });

  it('goes on with a quit after the question, or drops it', async () => {
    const { open, type, settle, world, quit } = setup();
    const window = await open();
    await type(window);
    world.isQuitting = true;
    window.close();
    // The app keeps running until there is an answer.
    expect(world.isQuitting).toBe(false);
    world.answerClose(false);
    await settle();
    expect(quit).not.toHaveBeenCalled();

    // This time the question is already open when the user quits.
    window.close();
    world.isQuitting = true;
    window.close();
    world.answerClose(true);
    await settle();
    expect(window.isGone).toBe(true);
    expect(quit).toHaveBeenCalledOnce();
  });

  it('is asked about once when the app quits, and then closes', async () => {
    const { open, type, settle, world, capture, confirmClose } = setup();
    const window = await open();
    const [empty] = capture.quitGuards();
    expect(await empty.save()).toBe('saved');
    expect(empty.mayHoldText()).toBe(false);

    await type(window);
    const [guard] = capture.quitGuards();
    expect(await guard.save()).toBe('unsaved');
    expect(guard.mayHoldText()).toBe(true);
    const answer = guard.ask();
    expect(window.calls).toContain('focus');
    world.answerClose(true);
    expect(await answer).toBe(true);
    guard.release();

    world.isQuitting = true;
    window.close();
    await settle();
    expect(window.isGone).toBe(true);
    expect(confirmClose).toHaveBeenCalledOnce();
  });

  it('does not ask about text that was saved while another window was asked', async () => {
    const { open, type, saveAs, capture, confirmClose } = setup();
    const window = await open();
    await type(window);
    const [guard] = capture.quitGuards();
    expect(await guard.save()).toBe('unsaved');
    await saveAs(window, { state: 'saved', threadId: THREAD });
    expect(await guard.ask()).toBe(true);
    window.destroy();
    expect(await guard.ask()).toBe(true);
    expect(confirmClose).not.toHaveBeenCalled();
  });

  it('says that a window is gone, unless the app is quitting', async () => {
    const { open, world, onClosed } = setup();
    (await open()).close();
    expect(onClosed).toHaveBeenCalledOnce();
    const window = await open();
    world.isQuitting = true;
    window.close();
    expect(window.isGone).toBe(true);
    expect(onClosed).toHaveBeenCalledOnce();
  });

  it('asks again when the quit was called off somewhere else', async () => {
    const { open, type, capture, confirmClose } = setup();
    const window = await open();
    await type(window);
    capture.quitGuards()[0].release();
    window.close();
    expect(window.isGone).toBe(false);
    expect(confirmClose).toHaveBeenCalledOnce();
  });

  it('while it saves only puts it out of sight', async () => {
    const { open, save, answer, onCaptureSaved } = setup();
    const window = await open();
    void save(window);
    await vi.advanceTimersByTimeAsync(0);
    window.press('Escape');
    expect(window.isShown).toBe(false);
    expect(window.isGone).toBe(false);
    await answer({ state: 'waiting' });
    expect(window.isGone).toBe(true);
    expect(onCaptureSaved).toHaveBeenCalledOnce();
  });

  it('while it saves brings it back when the text is needed again', async () => {
    const { open, press, save, answer } = setup();
    const first = await open();
    void save(first);
    await vi.advanceTimersByTimeAsync(0);
    first.press('Escape');
    await answer({ state: 'refused', reason: OUT_OF_NOTES });
    // Without taking the keys from what the user does by now.
    expect(first.calls.at(-1)).toBe('showInactive');

    // Not exactly on top of the form that is in use now.
    void save(first);
    await vi.advanceTimersByTimeAsync(0);
    const second = await press(PASSAGE);
    await answer({ state: 'refused', reason: OUT_OF_NOTES });
    expect(first.isShown).toBe(true);
    expect(first.bounds.x).toBe(second.bounds.x + 32);
  });

  it('does not hold up a quit while it saves', async () => {
    const { open, save, world, onCaptureSaved } = setup();
    const window = await open();
    void save(window);
    await vi.advanceTimersByTimeAsync(0);
    world.isQuitting = true;
    window.close();
    expect(window.isGone).toBe(true);
    expect(onCaptureSaved).not.toHaveBeenCalled();
  });

  it('does not load the form again, which would only lose something', async () => {
    const { open } = setup();
    const window = await open();
    expect(window.press('F5')).toBe(true);
    expect(window.press('r', { control: true })).toBe(true);
    expect(window.press('R', { meta: true })).toBe(true);
    expect(window.press('r')).toBe(false);
  });
});

describe('while nobody is signed in', () => {
  async function signedOut() {
    const all = setup();
    all.world.canCapture = false;
    all.world.access = 'sign-in';
    const window = await all.press(PASSAGE);
    return { ...all, window };
  }

  it('asks for the sign-in without saying what was copied', async () => {
    const { window } = await signedOut();
    expect(window.loaded).toEqual([APP + SIGN_IN_PATH]);
    // The browser may be needed beside it.
    expect(window.isOnTop).toBe(false);
    expect(window.bounds.height).toBe(720);
  });

  it('goes on with what was copied after a sign-in here', async () => {
    const { window, world, settle, refreshMainWindow } = await signedOut();
    window.goTo('/login');
    world.canCapture = true;
    world.access = 'form';
    window.moveTo('/library');
    await settle();
    expect(window.text).toBe(PASSAGE);
    expect(window.isOnTop).toBe(true);
    expect(window.bounds.height).toBe(320);
    expect(refreshMainWindow).toHaveBeenCalledOnce();
  });

  it('goes on when the user has signed in somewhere else in the app', async () => {
    const { capture, window, world, settle } = await signedOut();
    capture.signedIn();
    await settle();
    expect(window.loaded).toHaveLength(1);
    world.access = 'form';
    capture.signedIn();
    await settle();
    expect(window.text).toBe(PASSAGE);
  });

  it('comes back from a sign-in in the browser', async () => {
    const { capture, window, world, settle, refreshMainWindow } =
      await signedOut();
    window.goTo('/login');
    capture.browserSignInStarted(window.webContents);
    expect(capture.showBrowserSignIn()).toBe(true);
    expect(window.calls.at(-1)).toBe('focus');
    world.access = 'form';
    expect(capture.browserSignedIn()).toBe(true);
    await settle();
    expect(window.text).toBe(PASSAGE);
    // The main window is given its first page by whoever signed in.
    expect(refreshMainWindow).not.toHaveBeenCalled();
    // The next one may start in the main window.
    expect(capture.showBrowserSignIn()).toBe(false);
  });

  it('shows here that a sign-in in the browser did not finish', async () => {
    const { capture, window } = await signedOut();
    const retry = `${APP}/login?desktop_sign_in=retry`;
    expect(capture.retryBrowserSignIn(retry)).toBe(false);
    capture.browserSignInStarted(window.webContents);
    expect(capture.retryBrowserSignIn(retry)).toBe(true);
    expect(window.url).toBe(retry);
  });

  it('leaves a sign-in of the main window to it', async () => {
    const { capture, window } = await signedOut();
    capture.browserSignInStarted({});
    expect(capture.showBrowserSignIn()).toBe(false);
    expect(capture.browserSignedIn()).toBe(false);
    capture.browserSignInStarted(window.webContents);
    window.destroy();
    expect(capture.showBrowserSignIn()).toBe(false);
  });

  it('keeps what was copied last', async () => {
    const { press, window, world, capture, settle } = await signedOut();
    await press('');
    await press(LINK);
    expect(window.loaded).toHaveLength(1);
    world.access = 'form';
    capture.signedIn();
    await settle();
    expect(window.text).toBe(LINK);
  });

  it('closes with Escape as well', async () => {
    const { window } = await signedOut();
    window.goTo('/login');
    window.press('Escape');
    expect(window.isGone).toBe(true);
  });
});

describe('without protected storage', () => {
  async function sharePage(text = LINK) {
    const all = setup();
    all.world.canCapture = false;
    all.world.access = 'page';
    const window = await all.press(text);
    window.goTo('/share');
    return { ...all, window };
  }

  it('hands a lone link to the share page', async () => {
    const { window, notify } = await sharePage();
    expect(window.url).toBe(`${APP}/share?url=${encodeURIComponent(LINK)}`);
    expect(notify).not.toHaveBeenCalled();
  });

  it('never puts text into the address, and says that it stays out', async () => {
    const { window, notify } = await sharePage(PASSAGE);
    expect(window.url).toBe(`${APP}/share?text=`);
    expect(notify).toHaveBeenCalledOnce();
  });

  it('closes when it has saved, and says so', async () => {
    const { window, savedByPage, onCaptureSaved } = await sharePage();
    window.moveTo(`/threads/${THREAD}`);
    expect(window.isGone).toBe(true);
    expect(savedByPage).toHaveBeenCalledWith(`/threads/${THREAD}`);
    expect(onCaptureSaved).toHaveBeenCalledOnce();
  });

  it('closes when it is cancelled', async () => {
    const { window, savedByPage } = await sharePage();
    window.moveTo('/library');
    expect(window.isGone).toBe(true);
    expect(savedByPage).not.toHaveBeenCalled();
  });

  it('stays for the sign-in when the session has ended', async () => {
    const { window, world, settle } = await sharePage();
    window.goTo('/login');
    window.goTo('/library');
    await settle();
    expect(window.isGone).toBe(false);
    // The same link again, now that somebody is signed in.
    expect(window.loaded).toHaveLength(2);
    expect(window.url).toContain(encodeURIComponent(LINK));
    expect(world.access).toBe('page');
  });

  it('leaves Escape to other pages, which may have a dialog open', async () => {
    const { window } = await sharePage();
    window.moveTo('/settings');
    expect(window.press('Escape')).toBe(false);
    expect(window.isGone).toBe(false);
  });

  it('does not replace what is being typed there', async () => {
    const { window, press } = await sharePage();
    window.press('v', { control: true });
    await press(`${LINK}/b`);
    expect(window.loaded).toHaveLength(1);
  });

  it('asks before a link that was typed there is lost', async () => {
    const { window, press, settle, world, confirmClose } = await sharePage();
    window.press('v', { control: true });
    window.press('Escape');
    expect(window.isGone).toBe(false);
    expect(confirmClose).toHaveBeenCalledOnce();
    world.answerClose(false);
    await settle();
    expect(window.isGone).toBe(false);
    // Nor does the shortcut replace it, although the form could be shown again.
    world.canCapture = true;
    world.access = 'form';
    await press(`${LINK}/c`);
    expect(window.loaded).toHaveLength(1);
    window.close();
    world.answerClose(true);
    await settle();
    expect(window.isGone).toBe(true);
  });

  it('does not ask once that link is saved or given up', async () => {
    for (const path of [`/threads/${THREAD}`, '/library']) {
      const { window, confirmClose } = await sharePage();
      window.press('v', { control: true });
      window.moveTo(path);
      expect(window.isGone).toBe(true);
      expect(confirmClose).not.toHaveBeenCalled();
    }
  });

  it('gives way to the form when the page does not load', async () => {
    const { window, world, recoveries } = await sharePage();
    expect(recoveries[0]()).toBeUndefined();
    world.canCapture = true;
    expect(recoveries[0]()).toContain('data:text/html');
    expect(window.isOnTop).toBe(true);
  });
});

describe('while it is open', () => {
  it('says when the connection goes and comes back', async () => {
    const { capture, open, world } = setup();
    const window = await open();
    capture.refreshConnection();
    expect(window.told).toEqual([]);
    world.connection = 'unreachable';
    capture.refreshConnection();
    capture.refreshConnection();
    world.connection = 'online';
    capture.refreshConnection();
    expect(window.told).toEqual([
      {
        type: 'connection',
        line: expect.stringContaining('Can’t reach Notesploy.'),
      },
      { type: 'connection', line: '' },
    ]);
  });

  it('follows the theme, frame and all', async () => {
    const { capture, open, world, paint } = setup();
    const window = await open();
    world.isDark = true;
    capture.refreshTheme();
    expect(window.told).toEqual([{ type: 'theme', dark: true }]);
    expect(paint).toHaveBeenCalledWith(window);
  });
});
