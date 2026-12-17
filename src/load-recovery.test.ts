import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  attachLoadRecovery,
  createReloadBudget,
  ERR_ABORTED,
  FIRST_LOAD_TIMEOUT_MS,
  type RecoverableWebContents,
} from './load-recovery';
import { offlinePageUrl } from './offline-page';

const APP = 'https://app.notesploy.com/';
const OFFLINE_PREFIX = 'data:text/html;charset=utf-8,';

class FakeWebContents extends EventEmitter {
  loadURL = vi.fn(async (_url: string) => undefined);
}

function setup(
  overrides: { isDark?: () => boolean; retryUrl?: () => string } = {},
) {
  const webContents = new FakeWebContents();
  const showWindow = vi.fn();
  const timers: { callback: () => void; ms: number }[] = [];
  const recovery = attachLoadRecovery(
    webContents as unknown as RecoverableWebContents,
    {
      appUrl: APP,
      retryUrl: overrides.retryUrl,
      isDark: overrides.isDark ?? (() => false),
      showWindow,
      now: () => Date.now(),
      setTimeout: (callback, ms) => {
        timers.push({ callback, ms });
        return timers.length;
      },
    },
  );
  const stallTimers = () =>
    timers.filter((t) => t.ms === FIRST_LOAD_TIMEOUT_MS);
  const failMainFrame = (errorCode = -105, url = APP) =>
    webContents.emit('did-fail-load', {}, errorCode, 'x', url, true, 1, 1);
  return {
    webContents,
    showWindow,
    timers,
    recovery,
    stallTimers,
    failMainFrame,
  };
}

function loadedUrls(webContents: FakeWebContents) {
  return webContents.loadURL.mock.calls.map((call) => call[0]);
}

describe('attachLoadRecovery', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('loads the offline page and shows the window on a main-frame failure', () => {
    const { webContents, showWindow, failMainFrame, recovery } = setup();
    failMainFrame(-105);
    expect(showWindow).toHaveBeenCalledTimes(1);
    expect(loadedUrls(webContents)).toEqual([
      offlinePageUrl({ appUrl: APP, dark: false, attempt: 0 }),
    ]);
    expect(loadedUrls(webContents)[0].startsWith(OFFLINE_PREFIX)).toBe(true);
    expect(recovery.hasShownOfflinePage()).toBe(true);
  });

  it('passes the system theme and a growing attempt count to the offline page', () => {
    const { webContents, failMainFrame } = setup({ isDark: () => true });
    failMainFrame();
    failMainFrame();
    const [first, second] = loadedUrls(webContents);
    expect(first).toBe(offlinePageUrl({ appUrl: APP, dark: true, attempt: 0 }));
    expect(second).toBe(
      offlinePageUrl({ appUrl: APP, dark: true, attempt: 1 }),
    );
  });

  it('ignores aborted loads, subframes and loads that were not failures', () => {
    const { webContents, showWindow, failMainFrame, recovery } = setup();
    failMainFrame(ERR_ABORTED);
    webContents.emit('did-fail-load', {}, -105, 'x', APP, false, 1, 1);
    expect(showWindow).not.toHaveBeenCalled();
    expect(webContents.loadURL).not.toHaveBeenCalled();
    expect(recovery.hasShownOfflinePage()).toBe(false);
  });

  it('does not loop when the offline page itself fails', () => {
    const { webContents, showWindow, failMainFrame } = setup();
    failMainFrame(-105);
    webContents.loadURL.mockClear();
    failMainFrame(-105, offlinePageUrl({ appUrl: APP, dark: false }));
    expect(webContents.loadURL).not.toHaveBeenCalled();
    expect(showWindow).toHaveBeenCalledTimes(2);
  });

  it('shows the offline page again when a later main-frame load fails', () => {
    const { webContents, failMainFrame } = setup();
    failMainFrame(-105);
    failMainFrame(-105);
    expect(webContents.loadURL).toHaveBeenCalledTimes(2);
  });

  it('loads through load() and reports the URL to the window', () => {
    const { webContents, recovery } = setup();
    recovery.load('https://app.notesploy.com/library');
    expect(loadedUrls(webContents)).toEqual([
      'https://app.notesploy.com/library',
    ]);
  });

  it('shows the window and the offline page when a load never finishes', () => {
    const { webContents, showWindow, recovery, timers } = setup();
    recovery.load(APP);
    timers[0].callback();
    expect(showWindow).toHaveBeenCalledTimes(1);
    expect(loadedUrls(webContents)[1].startsWith(OFFLINE_PREFIX)).toBe(true);
    expect(recovery.hasShownOfflinePage()).toBe(true);
  });

  it('does not replace a page that finished loading', () => {
    const { webContents, showWindow, recovery, timers } = setup();
    recovery.load(APP);
    webContents.emit('did-finish-load');
    timers[0].callback();
    expect(showWindow).not.toHaveBeenCalled();
    expect(loadedUrls(webContents)).toEqual([APP]);
  });

  it('arms the first-load timeout at 30 seconds for an app-origin load', () => {
    const { recovery, stallTimers } = setup();
    recovery.load(APP);
    expect(stallTimers()).toHaveLength(1);
    expect(FIRST_LOAD_TIMEOUT_MS).toBe(30_000);
  });

  it('does not arm a stall timer for the offline page or other origins', () => {
    const { recovery, stallTimers, timers } = setup();
    recovery.load('https://example.com/');
    recovery.load(offlinePageUrl({ appUrl: APP, dark: false, attempt: 0 }));
    expect(stallTimers()).toHaveLength(0);
    expect(timers).toHaveLength(0);
  });

  it('re-arms the timer for every app-origin navigation, not only the first', () => {
    const { webContents, showWindow, recovery, timers } = setup();
    recovery.load(APP);
    // The first load finishes; a later deep link navigation then stalls.
    webContents.emit('did-finish-load');
    recovery.load('https://app.notesploy.com/threads/1');
    expect(timers).toHaveLength(2);
    timers[1].callback();
    expect(showWindow).toHaveBeenCalledTimes(1);
    expect(loadedUrls(webContents)[2].startsWith(OFFLINE_PREFIX)).toBe(true);
  });

  it('lets a newer navigation supersede the timer of an older one', () => {
    const { webContents, showWindow, recovery, timers } = setup();
    recovery.load(APP);
    recovery.load('https://app.notesploy.com/library');
    timers[0].callback();
    expect(showWindow).not.toHaveBeenCalled();
    expect(webContents.loadURL).toHaveBeenCalledTimes(2);
  });

  it('retries from the offline page to the configured retry URL', () => {
    const target = 'https://app.notesploy.com/threads/pending';
    const { webContents, failMainFrame } = setup({ retryUrl: () => target });
    failMainFrame(-105);
    expect(loadedUrls(webContents)).toEqual([
      offlinePageUrl({ appUrl: target, dark: false, attempt: 0 }),
    ]);
  });

  it('reloads the app after a renderer crash, at most 3 times in 60 seconds', () => {
    const { webContents, showWindow, recovery } = setup();
    for (let i = 0; i < 3; i++) {
      webContents.emit('render-process-gone', {}, { reason: 'crashed' });
      vi.advanceTimersByTime(1_000);
    }
    expect(loadedUrls(webContents)).toEqual([APP, APP, APP]);
    expect(showWindow).not.toHaveBeenCalled();

    webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    expect(loadedUrls(webContents)[3]).toBe(
      offlinePageUrl({ appUrl: APP, dark: false, attempt: 0 }),
    );
    expect(showWindow).toHaveBeenCalledTimes(1);
    expect(recovery.hasShownOfflinePage()).toBe(true);
  });

  it('allows another reload once the 60 second window has passed', () => {
    const { webContents } = setup();
    for (let i = 0; i < 3; i++) {
      webContents.emit('render-process-gone', {}, { reason: 'oom' });
    }
    vi.advanceTimersByTime(60_000);
    webContents.emit('render-process-gone', {}, { reason: 'oom' });
    expect(loadedUrls(webContents)).toEqual([APP, APP, APP, APP]);
  });

  it('tracks unresponsive and responsive without showing dialogs', () => {
    const { webContents, showWindow, recovery } = setup();
    expect(recovery.isUnresponsive()).toBe(false);
    webContents.emit('unresponsive');
    expect(recovery.isUnresponsive()).toBe(true);
    webContents.emit('responsive');
    expect(recovery.isUnresponsive()).toBe(false);
    expect(showWindow).not.toHaveBeenCalled();
    expect(webContents.loadURL).not.toHaveBeenCalled();
  });
});

describe('createReloadBudget', () => {
  it('allows the limit within the window and refuses beyond it', () => {
    const budget = createReloadBudget(3, 60_000);
    expect(budget.tryTake(0)).toBe(true);
    expect(budget.tryTake(1)).toBe(true);
    expect(budget.tryTake(2)).toBe(true);
    expect(budget.tryTake(3)).toBe(false);
    expect(budget.tryTake(59_999)).toBe(false);
    expect(budget.tryTake(60_000)).toBe(true);
  });
});
