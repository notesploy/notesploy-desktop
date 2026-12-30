import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import type { NewestVersion } from './update-notice';
import { createUpdates, type UpdatesOptions } from './updates';

const BETA: NewestVersion = {
  version: '0.9.0-beta.2',
  url: 'https://github.com/file.exe',
  isFile: true,
  installsItself: false,
};
const FINISHED: NewestVersion = {
  ...BETA,
  version: '1.0.0',
  installsItself: true,
};

function setUp(overrides: Partial<UpdatesOptions> = {}) {
  const events = new EventEmitter();
  const autoUpdater = {
    on: (event: string, listener: () => void) => events.on(event, listener),
    checkForUpdates: vi.fn(() => events.emit('checking-for-update')),
    quitAndInstall: vi.fn(),
  };
  const lookNow = vi.fn(async (): Promise<NewestVersion | undefined> => {
    return undefined;
  });
  const deps = {
    openUrl: vi.fn(),
    leaveFor: vi.fn<UpdatesOptions['leaveFor']>((restart) => restart()),
    notify: vi.fn<UpdatesOptions['notify']>(),
    onChange: vi.fn(),
  };
  const updates = createUpdates({
    currentVersion: '0.9.0-beta.1',
    isStoreInstall: false,
    autoUpdater,
    lookNow,
    ...deps,
    ...overrides,
  });
  return { updates, events, autoUpdater, lookNow, ...deps };
}

describe('createUpdates', () => {
  it('offers a version once and opens it on a click', () => {
    const { updates, notify, openUrl, onChange } = setUp();
    updates.found(BETA, true);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(updates.state()).toEqual({
      state: 'available',
      version: '0.9.0-beta.2',
    });
    expect(notify).toHaveBeenCalledExactlyOnceWith(
      'Notesploy 0.9.0-beta.2 is available',
      expect.stringContaining('open the file to update'),
      expect.any(Function),
    );
    notify.mock.calls[0][2]();
    expect(openUrl).toHaveBeenCalledExactlyOnceWith(BETA.url);
    updates.found(BETA, false);
    expect(notify).toHaveBeenCalledTimes(1);
    updates.found(undefined, false);
    expect(updates.state()).toEqual({ state: 'current', version: null });
    expect(updates.install()).toEqual({
      ok: false,
      message: 'You have the newest version.',
    });
  });

  it('names the version that is ready and restarts only on a click', () => {
    const { updates, autoUpdater, notify, leaveFor } = setUp();
    updates.downloaded('1.0.0');
    expect(updates.state()).toEqual({ state: 'ready', version: '1.0.0' });
    expect(notify.mock.calls[0][0]).toBe('Notesploy 1.0.0 is ready');
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    // The same one again, an hour later.
    updates.downloaded('1.0.0');
    expect(notify).toHaveBeenCalledTimes(1);
    leaveFor.mockImplementationOnce(() => {});
    notify.mock.calls[0][2]();
    // Not while a page still has something to save.
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    notify.mock.calls[0][2]();
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  it('copes with a release whose name has no number', () => {
    const { updates, notify } = setUp();
    updates.downloaded(undefined);
    expect(updates.state()).toEqual({ state: 'ready', version: null });
    expect(notify.mock.calls[0][0]).toBe('An update for Notesploy is ready');
  });

  it('does not announce a download when an update is ready to use', () => {
    const { updates, notify } = setUp();
    updates.downloaded('1.0.0');
    updates.found({ ...BETA, version: '1.1.0-beta.1' }, true);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(updates.state().state).toBe('ready');
  });

  it('answers when the user asks', async () => {
    const { updates, lookNow, openUrl } = setUp();
    expect(await updates.check()).toEqual({ state: 'current' });
    lookNow.mockRejectedValueOnce(new TypeError('offline'));
    expect(await updates.check()).toEqual({ state: 'unknown' });
    // The notice reports what it finds before it answers.
    lookNow.mockImplementationOnce(async () => {
      updates.found(BETA, false);
      return BETA;
    });
    expect(await updates.check()).toEqual({
      state: 'available',
      version: '0.9.0-beta.2',
      isFile: true,
    });
    expect(updates.install()).toEqual({ ok: true });
    expect(openUrl).toHaveBeenCalledExactlyOnceWith(BETA.url);
  });

  it('asks the auto-updater, but never while it is busy', async () => {
    const { updates, events, autoUpdater, lookNow } = setUp();
    lookNow.mockResolvedValue(FINISHED);
    // Its check at the start is over.
    events.emit('checking-for-update');
    events.emit('update-not-available');
    const downloading = { state: 'downloading', version: '1.0.0' };
    expect(await updates.check()).toEqual(downloading);
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    events.emit('update-available');
    expect(await updates.check()).toEqual(downloading);
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(updates.state()).toEqual({
      state: 'available',
      version: '1.0.0',
      downloading: true,
    });
    expect(updates.install()).toEqual({
      ok: false,
      message: expect.stringContaining('still being downloaded'),
    });
    updates.downloaded('1.0.0');
    expect(updates.state().state).toBe('ready');
  });

  it.each(['error', 'update-not-available'])(
    'offers the file when the auto-updater ends with %s',
    async (event) => {
      const { updates, events, lookNow, openUrl } = setUp();
      lookNow.mockResolvedValue(FINISHED);
      events.emit('checking-for-update');
      await updates.check();
      events.emit(event);
      expect(updates.answer()).toEqual({
        state: 'available',
        version: '1.0.0',
        isFile: true,
      });
      updates.install();
      expect(openUrl).toHaveBeenCalledExactlyOnceWith(FINISHED.url);
    },
  );

  it('offers the file where the auto-updater does not run', async () => {
    const { updates, autoUpdater, lookNow } = setUp();
    lookNow.mockResolvedValue(FINISHED);
    expect(await updates.check()).toMatchObject({ state: 'available' });
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
  });

  it('leaves everything to the Microsoft Store there', async () => {
    const { updates, lookNow } = setUp({ isStoreInstall: true });
    expect(await updates.check()).toEqual({ state: 'store' });
    expect(updates.state()).toEqual({ state: 'store', version: null });
    expect(lookNow).not.toHaveBeenCalled();
  });

  it('has words and at most one button for every answer', () => {
    const { updates } = setUp();
    const actions = [
      { state: 'current' as const },
      { state: 'unknown' as const },
      { state: 'store' as const },
      { state: 'downloading' as const, version: '1.0.0' },
      { state: 'available' as const, version: '1.0.0', isFile: true },
      { state: 'available' as const, version: '1.0.0', isFile: false },
      { state: 'ready' as const, version: '1.0.0' },
    ].map((answer) => {
      const { message, detail, action } = updates.describe(answer);
      expect(message).toMatch(/Notesploy|newest/);
      expect(`${message} ${detail}`.toLowerCase()).not.toContain('fail');
      return action;
    });
    expect(actions).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      'Download',
      'Open the download page',
      'Restart now',
    ]);
  });
});
