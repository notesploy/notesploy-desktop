import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  createFindBar,
  FIND_BAR_FOCUS_CHANNEL,
  FIND_BAR_REQUEST_CHANNEL,
  FIND_BAR_STATE_CHANNEL,
  findBarBounds,
  findBarUrl,
  isListPage,
  matchCounter,
  MAX_QUERY_LENGTH,
  parseFindBarRequest,
  renderFindBar,
  type FindBarRequest,
  type FindBarView,
  type FindBarWindow,
} from './find-bar';

const APP = 'https://app.notesploy.com';

class FakeContents extends EventEmitter {
  loadURL = vi.fn(async (_url: string) => {});
  send = vi.fn((_channel: string, _value: unknown) => {});
  focus = vi.fn();
  isFocused = vi.fn(() => true);
  isDestroyed = vi.fn(() => false);
  close = vi.fn();
}

class FakePage extends EventEmitter {
  requestId = 0;
  findInPage = vi.fn(
    (_text: string, _options: { forward: boolean; findNext: boolean }) =>
      ++this.requestId,
  );
  stopFindInPage = vi.fn();
  focus = vi.fn();
  getURL = vi.fn(() => `${APP}/library`);
}

function setup() {
  const page = new FakePage();
  const window = Object.assign(new EventEmitter(), {
    webContents: page,
    contentView: { addChildView: vi.fn() },
    size: [1280, 800],
    getContentSize: () => window.size,
  });
  const views: Array<{
    options: { webPreferences: Record<string, unknown> };
    webContents: FakeContents;
    setBackgroundColor: ReturnType<typeof vi.fn>;
    setBounds: ReturnType<typeof vi.fn>;
    setVisible: ReturnType<typeof vi.fn>;
  }> = [];
  class FakeView {
    webContents = new FakeContents();
    setBackgroundColor = vi.fn();
    setBounds = vi.fn();
    setVisible = vi.fn();
    constructor(public options: { webPreferences: Record<string, unknown> }) {
      views.push(this);
    }
  }
  const ipcMain = new EventEmitter();
  const theme = { dark: false };
  const calls = {
    onZoom: vi.fn(),
    onReload: vi.fn(),
    isOffline: vi.fn(() => false),
    onSearchAll: vi.fn(),
  };
  const bar = createFindBar({
    window: window as unknown as FindBarWindow<FindBarView>,
    WebContentsView: FakeView as unknown as new (
      options: object,
    ) => FindBarView,
    ipcMain,
    preloadPath: '/build/find-bar-preload.cjs',
    isDark: () => theme.dark,
    ...calls,
  });
  const contents = () => views[views.length - 1].webContents;
  // A message from the bar's page, as its preload sends it.
  const say = (request: FindBarRequest, sender: unknown = contents()) =>
    ipcMain.emit(FIND_BAR_REQUEST_CHANNEL, { sender }, request);
  const found = (matches: number, current = 1, requestId = page.requestId) =>
    page.emit(
      'found-in-page',
      {},
      {
        requestId,
        activeMatchOrdinal: current,
        matches,
      },
    );
  const sent = (channel: string) =>
    contents()
      .send.mock.calls.filter((call) => call[0] === channel)
      .map((call) => call[1]);
  const openReady = () => {
    bar.open();
    say({ type: 'ready' });
  };
  return {
    ...calls,
    page,
    window,
    views,
    ipcMain,
    theme,
    bar,
    contents,
    say,
    found,
    sent,
    openReady,
    lastState: () => sent(FIND_BAR_STATE_CHANNEL).at(-1),
  };
}

function press(
  contents: FakeContents,
  key: string,
  modifiers: { control?: boolean; alt?: boolean; shift?: boolean } = {},
) {
  const event = { preventDefault: vi.fn() };
  contents.emit('before-input-event', event, {
    type: 'keyDown',
    key,
    control: false,
    meta: false,
    alt: false,
    shift: false,
    ...modifiers,
  });
  return event.preventDefault.mock.calls.length > 0;
}

describe('opening the find bar', () => {
  it('makes no view until the bar is first opened', () => {
    const { views, bar } = setup();
    expect(views).toHaveLength(0);
    expect(bar.isOpen()).toBe(false);
  });

  it('shows a sandboxed, isolated view under the title strip', () => {
    const { bar, views, window } = setup();
    bar.open();
    expect(bar.isOpen()).toBe(true);
    expect(views).toHaveLength(1);
    expect(views[0].options.webPreferences).toMatchObject({
      preload: '/build/find-bar-preload.cjs',
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      devTools: false,
    });
    expect(window.contentView.addChildView).toHaveBeenCalledWith(views[0]);
    expect(views[0].setBounds).toHaveBeenLastCalledWith(findBarBounds(1280));
    expect(views[0].setVisible).toHaveBeenLastCalledWith(true);
    expect(views[0].webContents.loadURL).toHaveBeenCalledWith(
      findBarUrl(false),
    );
    expect(views[0].webContents.focus).toHaveBeenCalled();
  });

  it('waits for the page to be ready before it sends anything', () => {
    const { bar, contents, say, sent } = setup();
    bar.open();
    expect(contents().send).not.toHaveBeenCalled();
    say({ type: 'ready' });
    expect(sent(FIND_BAR_STATE_CHANNEL)).toEqual([
      { dark: false, counter: '', missing: false },
    ]);
    expect(sent(FIND_BAR_FOCUS_CHANNEL)).toEqual(['']);
  });

  it('does not take the focus when it was closed before it was ready', () => {
    const { bar, say, sent } = setup();
    bar.open();
    bar.close();
    say({ type: 'ready' });
    expect(sent(FIND_BAR_FOCUS_CHANNEL)).toEqual([]);
  });

  it('reuses the view, selects the last query and searches only on Enter', () => {
    const { bar, views, page, say, sent, openReady } = setup();
    openReady();
    say({ type: 'query', text: 'tea' });
    bar.close();
    page.findInPage.mockClear();
    bar.open();
    expect(views).toHaveLength(1);
    expect(sent(FIND_BAR_FOCUS_CHANNEL).at(-1)).toBe('tea');
    expect(page.findInPage).not.toHaveBeenCalled();
    say({ type: 'next' });
    expect(page.findInPage).toHaveBeenCalledWith('tea', {
      forward: true,
      findNext: true,
    });
  });

  it('keeps the counter when it is opened while already open', () => {
    const { bar, found, say, openReady, lastState } = setup();
    openReady();
    say({ type: 'query', text: 'tea' });
    found(12, 3);
    bar.open();
    expect(lastState()).toMatchObject({ counter: '3 of 12' });
  });
});

describe('searching', () => {
  it('starts a new search for each query and steps with next and previous', () => {
    const { page, say, openReady } = setup();
    openReady();
    say({ type: 'query', text: 't' });
    say({ type: 'query', text: 'te' });
    say({ type: 'next' });
    say({ type: 'previous' });
    expect(page.findInPage.mock.calls).toEqual([
      ['t', { forward: true, findNext: true }],
      ['te', { forward: true, findNext: true }],
      ['te', { forward: true, findNext: false }],
      ['te', { forward: false, findNext: false }],
    ]);
  });

  it('shows the counter and nothing else from the page', () => {
    const { page, say, openReady, lastState } = setup();
    openReady();
    say({ type: 'query', text: 'tea' });
    page.emit(
      'found-in-page',
      {},
      {
        requestId: page.requestId,
        activeMatchOrdinal: 3,
        matches: 12,
        selectionArea: { x: 1, y: 2, width: 3, height: 4 },
      },
    );
    expect(lastState()).toEqual({
      dark: false,
      counter: '3 of 12',
      missing: false,
    });
  });

  it('says when nothing matches', () => {
    const { page, found, say, openReady, lastState } = setup();
    page.getURL.mockReturnValue(`${APP}/threads/1`);
    openReady();
    say({ type: 'query', text: 'xyzzy' });
    found(0, 0);
    expect(lastState()).toMatchObject({ counter: 'No matches', missing: true });
  });

  it('steps with the bar in view and the focus on the page', () => {
    const { bar, page, contents, say, openReady } = setup();
    openReady();
    say({ type: 'query', text: 'tea' });
    contents().focus.mockClear();
    bar.next();
    bar.previous();
    expect(page.findInPage.mock.calls.slice(1)).toEqual([
      ['tea', { forward: true, findNext: false }],
      ['tea', { forward: false, findNext: false }],
    ]);
    expect(contents().focus).not.toHaveBeenCalled();
  });

  it('opens a closed bar with the last query and goes on from there', () => {
    const { bar, page, found, say, openReady, lastState } = setup();
    openReady();
    say({ type: 'query', text: 'tea' });
    bar.close();
    page.findInPage.mockClear();
    bar.next();
    expect(bar.isOpen()).toBe(true);
    expect(page.findInPage).toHaveBeenCalledWith('tea', {
      forward: true,
      findNext: true,
    });
    found(12, 3);
    expect(lastState()).toMatchObject({ counter: '3 of 12' });
  });

  it('only opens the bar when nothing was looked for yet', () => {
    const { bar, page } = setup();
    bar.previous();
    expect(bar.isOpen()).toBe(true);
    expect(page.findInPage).not.toHaveBeenCalled();
  });

  it('ignores a late result of an earlier query', () => {
    const { page, found, say, openReady, lastState } = setup();
    openReady();
    say({ type: 'query', text: 't' });
    const early = page.requestId;
    say({ type: 'query', text: 'te' });
    found(5, 2);
    found(99, 1, early);
    expect(lastState()).toMatchObject({ counter: '2 of 5' });
  });

  it('clears the search when the field is emptied', () => {
    const { page, found, say, openReady, lastState } = setup();
    openReady();
    say({ type: 'query', text: 't' });
    found(5);
    page.findInPage.mockClear();
    say({ type: 'query', text: '' });
    say({ type: 'next' });
    expect(page.stopFindInPage).toHaveBeenLastCalledWith('clearSelection');
    expect(page.findInPage).not.toHaveBeenCalled();
    expect(lastState()).toMatchObject({ counter: '', missing: false });
  });
});

describe('a word that is not in the list yet', () => {
  const lookFor = (text: string, path = '/library') => {
    const world = setup();
    world.page.getURL.mockReturnValue(APP + path);
    world.openReady();
    world.say({ type: 'query', text });
    return world;
  };

  it('says that it may be elsewhere, and offers to search all notes', () => {
    const { found, lastState, views } = lookFor('oolong');
    found(0, 0);
    expect(lastState()).toEqual({
      dark: false,
      counter: 'Not on this page',
      missing: true,
      elsewhere: true,
      canSearchAll: true,
    });
    const wide = findBarBounds(1280, true);
    expect(wide.width).toBeGreaterThan(findBarBounds(1280).width);
    expect(views[0].setBounds).toHaveBeenLastCalledWith(wide);
  });

  it('is a narrow bar again once something is found', () => {
    const { found, say, lastState, views } = lookFor('oolong');
    found(0, 0);
    say({ type: 'query', text: 'oo' });
    found(2);
    expect(lastState()).toEqual({
      dark: false,
      counter: '1 of 2',
      missing: false,
    });
    expect(views[0].setBounds).toHaveBeenLastCalledWith(findBarBounds(1280));
  });

  it('closes and searches all notes', () => {
    const { bar, page, found, say, onSearchAll } = lookFor('oolong & tea');
    found(0, 0);
    say({ type: 'search' });
    expect(bar.isOpen()).toBe(false);
    expect(page.focus).toHaveBeenCalledTimes(1);
    expect(onSearchAll.mock.calls).toEqual([['oolong & tea']]);
  });

  it('does so only when that was offered', () => {
    const { found, say, onSearchAll } = lookFor('oolong');
    say({ type: 'search' });
    found(3);
    say({ type: 'search' });
    expect(onSearchAll).not.toHaveBeenCalled();
  });

  it('leaves the button out while offline', () => {
    const world = lookFor('oolong');
    world.isOffline.mockReturnValue(true);
    world.found(0, 0);
    expect(world.lastState()).toEqual({
      dark: false,
      counter: 'Not on this page',
      missing: true,
      elsewhere: true,
    });
  });

  it.each([
    ['/library', true],
    ['/library/collections/tea', true],
    ['/library/spaces/category-1', true],
    ['/bookmarks', true],
    ['/bookmarks/clean-up', false],
    ['/library/t/11111111-1111-4111-8111-111111111111', false],
    ['/threads/11111111-1111-4111-8111-111111111111', false],
    ['/settings', false],
  ])('knows the pages that load their cards bit by bit: %s', (path, isList) => {
    expect(isListPage(`${APP}${path}?view=saved`)).toBe(isList);
  });
});

describe('closing the find bar', () => {
  it('stops the search, hides the view and focuses the page', () => {
    const { bar, views, page, found, say, openReady, lastState } = setup();
    openReady();
    say({ type: 'query', text: 'tea' });
    found(12, 3);
    say({ type: 'close' });
    expect(bar.isOpen()).toBe(false);
    expect(page.stopFindInPage).toHaveBeenLastCalledWith('keepSelection');
    expect(views[0].setVisible).toHaveBeenLastCalledWith(false);
    expect(page.focus).toHaveBeenCalledTimes(1);
    expect(lastState()).toMatchObject({ counter: '' });
    // A result that was still on its way changes nothing.
    found(12, 4);
    expect(lastState()).toMatchObject({ counter: '' });
    bar.close();
    expect(page.focus).toHaveBeenCalledTimes(1);
  });

  it('closes when the page loads another document', () => {
    const { bar, page, openReady } = setup();
    openReady();
    page.emit('did-navigate');
    expect(bar.isOpen()).toBe(false);
    expect(page.focus).toHaveBeenCalledTimes(1);
  });

  it('leaves the focus alone on navigation when the bar did not have it', () => {
    const { bar, contents, page, openReady } = setup();
    openReady();
    contents().isFocused.mockReturnValue(false);
    page.emit('did-navigate');
    expect(bar.isOpen()).toBe(false);
    expect(page.focus).not.toHaveBeenCalled();
  });

  it('stays open but drops the counter when the web app changes the page', () => {
    const { bar, page, found, say, openReady, lastState } = setup();
    openReady();
    say({ type: 'query', text: 'tea' });
    found(12, 3);
    page.emit('did-navigate-in-page', {}, `${APP}/library?query=a`, true);
    page.emit('did-navigate-in-page', {}, `${APP}/other`, false);
    expect(lastState()).toMatchObject({ counter: '3 of 12' });
    page.emit('did-navigate-in-page', {}, `${APP}/bookmarks`, true);
    expect(bar.isOpen()).toBe(true);
    expect(lastState()).toMatchObject({ counter: '' });
    say({ type: 'next' });
    expect(page.findInPage).toHaveBeenLastCalledWith('tea', {
      forward: true,
      findNext: true,
    });
  });
});

describe('following the window', () => {
  it('moves with the right edge while open', () => {
    const { bar, views, window, openReady } = setup();
    openReady();
    window.size = [900, 600];
    window.emit('resize');
    expect(views[0].setBounds).toHaveBeenLastCalledWith(findBarBounds(900));
    bar.close();
    views[0].setBounds.mockClear();
    window.emit('resize');
    expect(views[0].setBounds).not.toHaveBeenCalled();
  });

  it('keeps clear of the title strip and inside a narrow window', () => {
    expect(findBarBounds(1280)).toEqual({
      x: 888,
      y: 40,
      width: 376,
      height: 60,
    });
    expect(findBarBounds(300)).toEqual({ x: 0, y: 40, width: 300, height: 60 });
  });

  it('follows the theme', () => {
    const { bar, theme, openReady, lastState } = setup();
    openReady();
    theme.dark = true;
    bar.refreshTheme();
    expect(lastState()).toMatchObject({ dark: true });
  });

  it('closes its own webContents and stops listening with the window', () => {
    const { bar, views, contents, ipcMain, window, openReady } = setup();
    openReady();
    window.emit('closed');
    expect(contents().close).toHaveBeenCalledTimes(1);
    expect(ipcMain.listenerCount(FIND_BAR_REQUEST_CHANNEL)).toBe(0);
    bar.destroy();
    bar.open();
    bar.close();
    bar.refreshTheme();
    expect(contents().close).toHaveBeenCalledTimes(1);
    expect(views).toHaveLength(1);
  });

  it('does not close a webContents that is already gone', () => {
    const { contents, window, openReady } = setup();
    openReady();
    contents().isDestroyed.mockReturnValue(true);
    window.emit('closed');
    expect(contents().close).not.toHaveBeenCalled();
  });

  it('makes a new bar with the same query after its process crashed', () => {
    const { bar, views, page, say, sent, openReady } = setup();
    openReady();
    say({ type: 'query', text: 'tea' });
    const { send } = views[0].webContents;
    send.mockClear();
    views[0].webContents.emit('render-process-gone');
    expect(send).not.toHaveBeenCalled();
    expect(bar.isOpen()).toBe(false);
    expect(page.focus).toHaveBeenCalledTimes(1);
    openReady();
    expect(views).toHaveLength(2);
    expect(sent(FIND_BAR_FOCUS_CHANNEL)).toEqual(['tea']);
  });
});

describe('messages to the find bar', () => {
  it('accepts them only from its own webContents', () => {
    const { bar, page, say, openReady } = setup();
    openReady();
    for (const sender of [page, new FakeContents(), undefined, null]) {
      say({ type: 'query', text: 'secret' }, sender ?? {});
      say({ type: 'close' }, sender ?? {});
    }
    expect(page.findInPage).not.toHaveBeenCalled();
    expect(bar.isOpen()).toBe(true);
  });

  it('ignores them while the bar is closed', () => {
    const { bar, page, say, openReady } = setup();
    openReady();
    bar.close();
    say({ type: 'query', text: 'tea' });
    say({ type: 'next' });
    expect(page.findInPage).not.toHaveBeenCalled();
  });

  it.each([
    [undefined],
    [null],
    ['close'],
    [{}],
    [{ type: 'other' }],
    [{ type: 'query' }],
    [{ type: 'query', text: 5 }],
    [{ type: 'query', text: 'a'.repeat(MAX_QUERY_LENGTH + 1) }],
  ])('refuses %j', (value) => {
    expect(parseFindBarRequest(value)).toBeUndefined();
  });

  it('keeps only the fields it knows', () => {
    expect(parseFindBarRequest({ type: 'next', text: 'x' })).toEqual({
      type: 'next',
    });
    expect(parseFindBarRequest({ type: 'query', text: 'x', y: 1 })).toEqual({
      type: 'query',
      text: 'x',
    });
  });
});

describe('reload and zoom keys while the bar has the focus', () => {
  it('sends them to the page', () => {
    const { onZoom, onReload, contents, openReady } = setup();
    openReady();
    const control = { control: true };
    expect(press(contents(), '=', control)).toBe(true);
    expect(press(contents(), '+', { control: true, shift: true })).toBe(true);
    expect(press(contents(), '-', control)).toBe(true);
    expect(press(contents(), '0', control)).toBe(true);
    expect(onZoom.mock.calls).toEqual([['in'], ['in'], ['out'], ['reset']]);
    expect(press(contents(), 'r', control)).toBe(true);
    expect(press(contents(), 'R', { control: true, shift: true })).toBe(true);
    // Caps Lock.
    expect(press(contents(), 'R', control)).toBe(true);
    expect(press(contents(), 'F5')).toBe(true);
    expect(press(contents(), 'F5', control)).toBe(true);
    expect(onReload.mock.calls).toEqual([
      [false],
      [true],
      [false],
      [false],
      [true],
    ]);
  });

  it('leaves every other key alone', () => {
    const { onZoom, onReload, contents, openReady } = setup();
    openReady();
    expect(press(contents(), 'r')).toBe(false);
    expect(press(contents(), '0')).toBe(false);
    expect(press(contents(), 'f', { control: true })).toBe(false);
    expect(press(contents(), 'v', { control: true })).toBe(false);
    expect(press(contents(), '0', { control: true, alt: true })).toBe(false);
    expect(press(contents(), 'F3')).toBe(false);
    expect(onReload).not.toHaveBeenCalled();
    expect(onZoom).not.toHaveBeenCalled();
  });
});

describe('renderFindBar', () => {
  it('has no script and a policy that refuses everything but its own style', () => {
    const html = renderFindBar(false);
    expect(html).not.toContain('<script');
    expect(html).toContain(
      `content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"`,
    );
    expect(html).not.toMatch(/https?:/);
  });

  it('starts in the right theme', () => {
    expect(renderFindBar(false)).toContain('<html lang="en">');
    expect(renderFindBar(true)).toContain('<html lang="en" class="dark">');
  });

  it('labels every control', () => {
    const html = renderFindBar(false);
    for (const label of [
      'Find in page',
      'Previous match',
      'Next match',
      'Close find bar',
    ]) {
      expect(html).toContain(`aria-label="${label}"`);
    }
  });

  it('builds a data: URL that decodes back to the page', () => {
    const prefix = 'data:text/html;charset=utf-8,';
    const url = findBarUrl(true);
    expect(url.startsWith(prefix)).toBe(true);
    expect(decodeURIComponent(url.slice(prefix.length))).toBe(
      renderFindBar(true),
    );
  });
});

describe('matchCounter', () => {
  it('counts from one, or says there is nothing', () => {
    expect(matchCounter(3, 12)).toBe('3 of 12');
    expect(matchCounter(1, 1)).toBe('1 of 1');
    expect(matchCounter(0, 0)).toBe('No matches');
  });
});

// Never called: a compile-time check that main.ts can pass Electron's own objects.
export function wireRealElectron(
  electron: typeof Electron.CrossProcessExports,
  window: Electron.BrowserWindow,
) {
  return createFindBar({
    window,
    WebContentsView: electron.WebContentsView,
    ipcMain: electron.ipcMain,
    preloadPath: '',
    isDark: () => electron.nativeTheme.shouldUseDarkColors,
    onZoom: () => {},
    onReload: () => {},
    isOffline: () => false,
    onSearchAll: () => {},
  });
}
