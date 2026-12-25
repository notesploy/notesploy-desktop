import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  attachLoadRecovery,
  createReloadBudget,
  ERR_ABORTED,
  FIRST_LOAD_TIMEOUT_MS,
  RECOVERY_TIMEOUT_MS,
  type RecoverableWebContents,
} from './load-recovery';
import { offlinePageUrl } from './offline-page';

const APP = 'https://app.notesploy.com/';
const OFFLINE_PREFIX = 'data:text/html;charset=utf-8,';

class FakeWebContents extends EventEmitter {
  loadURL = vi.fn(async (_url: string) => undefined);
}

function setup(
  overrides: {
    isDark?: () => boolean;
    retryUrl?: () => string;
    canRecover?: () => boolean;
    recover?: (url: string) => string | undefined;
    isWebApp?: () => Promise<boolean>;
  } = {},
) {
  const webContents = new FakeWebContents();
  const timers: { callback: () => void; ms: number }[] = [];
  const recovery = attachLoadRecovery(
    webContents as unknown as RecoverableWebContents,
    {
      appUrl: APP,
      retryUrl: overrides.retryUrl,
      canRecover: overrides.canRecover,
      recover: overrides.recover,
      isWebApp: overrides.isWebApp,
      isDark: overrides.isDark ?? (() => false),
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

  it('loads the offline page on a main-frame failure', () => {
    const { webContents, failMainFrame, recovery } = setup();
    failMainFrame(-105);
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
    const { webContents, failMainFrame, recovery } = setup();
    failMainFrame(ERR_ABORTED);
    webContents.emit('did-fail-load', {}, -105, 'x', APP, false, 1, 1);
    expect(webContents.loadURL).not.toHaveBeenCalled();
    expect(recovery.hasShownOfflinePage()).toBe(false);
  });

  it('does not loop when the offline page itself fails', () => {
    const { webContents, failMainFrame } = setup();
    failMainFrame(-105);
    webContents.loadURL.mockClear();
    failMainFrame(-105, offlinePageUrl({ appUrl: APP, dark: false }));
    expect(webContents.loadURL).not.toHaveBeenCalled();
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

  it('shows the offline page when a load never finishes', () => {
    const { webContents, recovery, timers } = setup();
    recovery.load(APP);
    timers[0].callback();
    expect(loadedUrls(webContents)[1].startsWith(OFFLINE_PREFIX)).toBe(true);
    expect(recovery.hasShownOfflinePage()).toBe(true);
  });

  it('does not replace a page that finished loading', () => {
    const { webContents, recovery, timers } = setup();
    recovery.load(APP);
    webContents.emit('did-finish-load');
    timers[0].callback();
    expect(loadedUrls(webContents)).toEqual([APP]);
  });

  it('does not replace a page that only waits for a picture', () => {
    const { webContents, recovery, timers } = setup();
    recovery.load(APP);
    webContents.emit('did-navigate', {}, APP, 200);
    webContents.emit('dom-ready');
    timers[0].callback();
    expect(loadedUrls(webContents)).toEqual([APP]);
  });

  it('does not take the page before it for the one that stalls', () => {
    const { webContents, recovery, timers } = setup();
    recovery.load(APP);
    // Still the old page: the new one has not answered.
    webContents.emit('dom-ready');
    timers[0].callback();
    expect(loadedUrls(webContents)[1].startsWith(OFFLINE_PREFIX)).toBe(true);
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
    const { webContents, recovery, timers } = setup();
    recovery.load(APP);
    // The first load finishes; a later deep link navigation then stalls.
    webContents.emit('did-finish-load');
    recovery.load('https://app.notesploy.com/threads/1');
    expect(timers).toHaveLength(2);
    timers[1].callback();
    expect(loadedUrls(webContents)[2].startsWith(OFFLINE_PREFIX)).toBe(true);
  });

  it('lets a newer navigation supersede the timer of an older one', () => {
    const { webContents, recovery, timers } = setup();
    recovery.load(APP);
    recovery.load('https://app.notesploy.com/library');
    timers[0].callback();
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
    const { webContents, recovery } = setup();
    for (let i = 0; i < 3; i++) {
      webContents.emit('render-process-gone', {}, { reason: 'crashed' });
      vi.advanceTimersByTime(1_000);
    }
    expect(loadedUrls(webContents)).toEqual([APP, APP, APP]);

    webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    expect(loadedUrls(webContents)[3]).toBe(
      offlinePageUrl({ appUrl: APP, dark: false, attempt: 0 }),
    );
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
    const { webContents, recovery } = setup();
    expect(recovery.isUnresponsive()).toBe(false);
    webContents.emit('unresponsive');
    expect(recovery.isUnresponsive()).toBe(true);
    webContents.emit('responsive');
    expect(recovery.isUnresponsive()).toBe(false);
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

describe('attachLoadRecovery with a copy on this computer', () => {
  const NOTE = `${APP}library/t/1`;
  const setupWithCopy = (
    recover = (url: string) => url as string | undefined,
  ) => setup({ canRecover: () => true, recover });
  const recoveryTimers = (timers: { callback: () => void; ms: number }[]) =>
    timers.filter((timer) => timer.ms === RECOVERY_TIMEOUT_MS);

  it('shows the copy instead of the offline page', () => {
    const { webContents, recovery, failMainFrame } = setupWithCopy();
    failMainFrame(-105, NOTE);
    expect(loadedUrls(webContents)).toEqual([NOTE]);
    expect(recovery.hasShownOfflinePage()).toBe(false);
  });

  it('shows the offline page when the copy does not load either', () => {
    const { webContents, failMainFrame, recovery } = setupWithCopy();
    failMainFrame(-105, NOTE);
    failMainFrame(-105, NOTE);
    expect(loadedUrls(webContents)[1].startsWith(OFFLINE_PREFIX)).toBe(true);
    expect(recovery.hasShownOfflinePage()).toBe(true);
  });

  it('can use the copy again after a page has loaded', () => {
    const { webContents, failMainFrame } = setupWithCopy();
    failMainFrame(-105, NOTE);
    webContents.emit('did-finish-load');
    failMainFrame(-105, NOTE);
    expect(loadedUrls(webContents)).toEqual([NOTE, NOTE]);
  });

  it('shows the offline page when there is no copy to show', () => {
    const { webContents, failMainFrame } = setupWithCopy(() => undefined);
    failMainFrame(-105, NOTE);
    expect(loadedUrls(webContents)[0].startsWith(OFFLINE_PREFIX)).toBe(true);
  });

  it('does not wait long for a server that gives no answer', () => {
    const { webContents, recovery, timers } = setupWithCopy();
    recovery.load(NOTE);
    recoveryTimers(timers)[0].callback();
    expect(loadedUrls(webContents)).toEqual([NOTE, NOTE]);
  });

  it('does nothing more once the window is closed', () => {
    const { webContents, recovery, timers } = setupWithCopy();
    recovery.load(NOTE);
    webContents.emit('destroyed');
    for (const { callback } of timers) callback();
    expect(loadedUrls(webContents)).toEqual([NOTE]);
  });

  it('counts from the answer when the user was asked about leaving first', () => {
    const { webContents, recovery, timers } = setupWithCopy();
    recovery.load(NOTE);
    recovery.restartTimers();
    const [before, after] = recoveryTimers(timers);
    before.callback();
    expect(loadedUrls(webContents)).toEqual([NOTE]);
    after.callback();
    expect(loadedUrls(webContents)).toEqual([NOTE, NOTE]);
    // The question can also come up when nothing is loading, as when the app quits.
    webContents.emit('did-finish-load');
    recovery.restartTimers();
    expect(recoveryTimers(timers)).toHaveLength(3);
  });

  it('leaves a page alone that has begun to show', () => {
    const { webContents, recovery, timers } = setupWithCopy();
    recovery.load(NOTE);
    webContents.emit('did-navigate');
    recoveryTimers(timers)[0].callback();
    expect(loadedUrls(webContents)).toEqual([NOTE]);
  });
});

describe('attachLoadRecovery on a server error', () => {
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const show = async (own: boolean, url = `${APP}library`, status = 502) => {
    const isWebApp = vi.fn(async () => own);
    const app = setup({ isWebApp });
    app.recovery.load(url);
    app.webContents.emit('did-navigate', {}, url, status);
    app.webContents.emit('dom-ready');
    await settle();
    return { ...app, isWebApp };
  };

  it('replaces a page that something in between has made', async () => {
    const { webContents, recovery } = await show(false);
    expect(loadedUrls(webContents)[1].startsWith(OFFLINE_PREFIX)).toBe(true);
    expect(recovery.hasShownOfflinePage()).toBe(true);
  });

  it('leaves the error page of the web app itself alone', async () => {
    const { webContents } = await show(true);
    expect(loadedUrls(webContents)).toHaveLength(1);
  });

  it('does not ask about other pages', async () => {
    const found = await show(false, `${APP}library`, 404);
    expect(found.isWebApp).not.toHaveBeenCalled();
    const elsewhere = await show(false, 'https://accounts.example/x');
    expect(elsewhere.isWebApp).not.toHaveBeenCalled();
  });

  it('does not replace a page that was opened meanwhile', async () => {
    let answer = (_own: boolean) => {};
    const { webContents, recovery } = setup({
      isWebApp: () => new Promise((resolve) => (answer = resolve)),
    });
    recovery.load(`${APP}library`);
    webContents.emit('did-navigate', {}, `${APP}library`, 502);
    webContents.emit('dom-ready');
    recovery.load(`${APP}settings`);
    answer(false);
    await settle();
    expect(loadedUrls(webContents)).toHaveLength(2);
  });
});

describe('attachLoadRecovery when a page refuses to be left', () => {
  it('does not replace that page when the time is up', () => {
    const { webContents, recovery, stallTimers, failMainFrame } = setup();
    recovery.load(`${APP}settings`);
    failMainFrame(ERR_ABORTED, `${APP}settings`);
    stallTimers()[0].callback();
    expect(loadedUrls(webContents)).toEqual([`${APP}settings`]);
  });

  it('still watches a newer load when an older one is given up', () => {
    const { webContents, recovery, stallTimers, failMainFrame } = setup();
    recovery.load(`${APP}settings`);
    recovery.load(`${APP}library`);
    failMainFrame(ERR_ABORTED, `${APP}settings`);
    stallTimers()[1].callback();
    expect(loadedUrls(webContents)[2].startsWith(OFFLINE_PREFIX)).toBe(true);
  });
});

describe('attachLoadRecovery after a crash', () => {
  it('returns to the page the user was on', () => {
    const { webContents } = setup({ retryUrl: () => `${APP}library/t/1` });
    webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    expect(loadedUrls(webContents)).toEqual([`${APP}library/t/1`]);
  });
});
