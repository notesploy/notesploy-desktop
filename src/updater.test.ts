import { describe, expect, it, vi } from 'vitest';
import {
  startAutoUpdates,
  UPDATE_INTERVAL,
  UPDATE_REPO,
  versionIn,
  type StartAutoUpdatesOptions,
  type UpdaterLogger,
} from './updater';

// The package's UpdateSourceType.ElectronPublicUpdateService is 0.
const PUBLIC_SERVICE = 0 as StartAutoUpdatesOptions['updateSourceType'];

function logger(): UpdaterLogger {
  return { log: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function options(
  overrides: Partial<StartAutoUpdatesOptions> = {},
): StartAutoUpdatesOptions & { updateElectronApp: ReturnType<typeof vi.fn> } {
  return {
    isPackaged: true,
    isStoreInstall: false,
    platform: 'win32',
    updateElectronApp: vi.fn(() => ({ stopUpdates: vi.fn() })),
    updateSourceType: PUBLIC_SERVICE,
    onDownloaded: vi.fn(),
    log: logger(),
    ...overrides,
  } as StartAutoUpdatesOptions & {
    updateElectronApp: ReturnType<typeof vi.fn>;
  };
}

describe('startAutoUpdates', () => {
  it('does not check for updates in development runs', () => {
    const opts = options({ isPackaged: false });
    expect(startAutoUpdates(opts)).toBe(false);
    expect(opts.updateElectronApp).not.toHaveBeenCalled();
  });

  it('leaves Microsoft Store installs to the Store', () => {
    const opts = options({ isStoreInstall: true });
    expect(startAutoUpdates(opts)).toBe(false);
    expect(opts.updateElectronApp).not.toHaveBeenCalled();
  });

  it.each(['win32', 'darwin'] as const)(
    'starts hourly checks against the public GitHub repo on %s',
    (platform) => {
      const opts = options({ platform });
      expect(startAutoUpdates(opts)).toBe(true);
      expect(opts.updateElectronApp).toHaveBeenCalledWith({
        updateSource: { type: PUBLIC_SERVICE, repo: UPDATE_REPO },
        updateInterval: UPDATE_INTERVAL,
        notifyUser: true,
        onNotifyUser: expect.any(Function),
        logger: opts.log,
      });
    },
  );

  it('hands a downloaded version on instead of opening a box', () => {
    const opts = options();
    startAutoUpdates(opts);
    const { onNotifyUser } = opts.updateElectronApp.mock.calls[0][0];
    onNotifyUser({ releaseName: '1.0.1' });
    expect(opts.onDownloaded).toHaveBeenCalledExactlyOnceWith('1.0.1');
  });

  it('keeps Linux packages on manual updates', () => {
    const opts = options({ platform: 'linux' });
    expect(startAutoUpdates(opts)).toBe(false);
    expect(opts.updateElectronApp).not.toHaveBeenCalled();
    expect(opts.log.info).toHaveBeenCalledWith(
      'Auto-updates are off on linux.',
    );
  });

  it('uses the repo and interval the release process expects', () => {
    expect(UPDATE_REPO).toBe('notesploy/notesploy-desktop');
    expect(UPDATE_INTERVAL).toBe('1 hour');
  });

  it('keeps the app running when the updater throws', () => {
    const opts = options({
      updateElectronApp: vi.fn(() => {
        throw new Error('bad options');
      }),
    });
    expect(startAutoUpdates(opts)).toBe(false);
    expect(opts.log.error).toHaveBeenCalledWith(
      'Auto-updates could not start: bad options',
    );
  });
});

describe('versionIn', () => {
  it.each([
    ['1.0.1', '1.0.1'],
    ['v1.0.1', '1.0.1'],
    ['Notesploy 1.2.0-beta.1', '1.2.0-beta.1'],
    ['Notesploy 1.2.0.', '1.2.0'],
    ['The spring release', undefined],
    ['', undefined],
    [undefined, undefined],
  ])('reads %j as %j', (name, version) => {
    expect(versionIn(name)).toBe(version);
  });
});
