import { describe, expect, it, vi } from 'vitest';
import {
  createLoginItem,
  createLoginItemOffer,
  removeLoginItemOnUninstall,
  startsHidden,
  windowsLaunchPath,
  type LoginItemOptions,
} from './login-item';

const NAME = 'com.squirrel.Notesploy.Notesploy';
const ROOT = 'C:\\Users\\Ann Lee\\AppData\\Local\\Notesploy';
const VERSIONED = `${ROOT}\\app-0.9.0\\Notesploy.exe`;
const STUB = `${ROOT}\\Notesploy.exe`;

function setUp(overrides: Partial<LoginItemOptions> = {}) {
  const disk = new Map<string, string>([
    [`${ROOT}\\Update.exe`, ''],
    [STUB, ''],
  ]);
  // The registry, or what macOS remembers.
  let item: { path?: string; args?: string[]; enabled: boolean } | undefined;
  const app = {
    getLoginItemSettings: vi.fn(
      (query?: { path?: string; args?: string[] }) => ({
        openAtLogin:
          item !== undefined &&
          item.path === query?.path &&
          item.args?.join() === query?.args?.join(),
        launchItems: item
          ? [
              {
                name: NAME,
                path: item.path ?? '',
                args: item.args ?? [],
                scope: 'user' as const,
                enabled: item.enabled,
              },
            ]
          : [],
      }),
    ),
    setLoginItemSettings: vi.fn(
      (settings: { openAtLogin?: boolean; path?: string; args?: string[] }) => {
        const { path, args } = settings;
        item = settings.openAtLogin ? { path, args, enabled: true } : undefined;
      },
    ),
  };
  const loginItem = createLoginItem({
    platform: 'win32',
    isPackaged: true,
    isStoreInstall: false,
    execPath: VERSIONED,
    app,
    files: {
      exists: (file) => disk.has(file),
      read: (file) => {
        const text = disk.get(file);
        if (text === undefined) throw new Error('ENOENT');
        return text;
      },
      write: (file, contents) => void disk.set(file, contents),
      remove: (file) => void disk.delete(file),
    },
    windowsName: NAME,
    autostartFolder: '/home/ann/.config/autostart',
    ...overrides,
  });
  return {
    loginItem,
    app,
    disk,
    switchOffInTaskManager: () => {
      if (item) item.enabled = false;
    },
  };
}

describe('createLoginItem', () => {
  it.each([
    { isPackaged: false },
    { isStoreInstall: true },
    { platform: 'freebsd' as const },
  ])('offers nothing with %o', (overrides) => {
    expect(setUp(overrides).loginItem).toBeUndefined();
  });

  it('starts the program that survives updates on Windows, hidden', () => {
    const { loginItem, app } = setUp();
    expect(loginItem?.isOn()).toBe(false);
    expect(loginItem?.set(true)).toBe(true);
    expect(app.setLoginItemSettings).toHaveBeenCalledExactlyOnceWith({
      openAtLogin: true,
      path: STUB,
      args: ['--hidden'],
      name: NAME,
    });
    expect(loginItem?.isOn()).toBe(true);
    expect(loginItem?.set(false)).toBe(true);
    expect(loginItem?.isOn()).toBe(false);
  });

  it('is off when the user switched it off in the Task Manager', () => {
    const { loginItem, switchOffInTaskManager } = setUp();
    loginItem?.set(true);
    switchOffInTaskManager();
    expect(loginItem?.isOn()).toBe(false);
    // Asked for again, it is switched on again.
    expect(loginItem?.set(true)).toBe(true);
  });

  it('uses the login item of macOS, which takes no arguments', () => {
    const { loginItem, app } = setUp({ platform: 'darwin' });
    expect(loginItem?.set(true)).toBe(true);
    expect(app.setLoginItemSettings).toHaveBeenCalledExactlyOnceWith({
      openAtLogin: true,
    });
  });

  it('says when macOS did not take it', () => {
    const { loginItem, app } = setUp({ platform: 'darwin' });
    app.setLoginItemSettings.mockImplementation(() => {});
    expect(loginItem?.set(true)).toBe(false);
  });

  it('writes a desktop entry on Linux', () => {
    const file = '/home/ann/.config/autostart/notesploy.desktop';
    const { loginItem, app, disk } = setUp({
      platform: 'linux',
      execPath: '/opt/My $Apps/100%/Notesploy',
    });
    expect(loginItem?.isOn()).toBe(false);
    expect(loginItem?.set(true)).toBe(true);
    const lines = disk.get(file)?.split('\n');
    expect(lines?.[0]).toBe('[Desktop Entry]');
    expect(lines).toContain(
      String.raw`Exec="/opt/My \\$Apps/100%%/Notesploy" --hidden`,
    );
    expect(lines).toContain('TryExec=/opt/My $Apps/100%/Notesploy');
    expect(app.setLoginItemSettings).not.toHaveBeenCalled();
    // Switched off in the settings of the desktop.
    disk.set(file, `${disk.get(file)}Hidden=true\n`);
    expect(loginItem?.isOn()).toBe(false);
    expect(loginItem?.set(false)).toBe(true);
    expect(disk.has(file)).toBe(false);
  });

  it('says when the desktop entry could not be written', () => {
    const { loginItem } = setUp({
      platform: 'linux',
      files: {
        exists: () => false,
        read: () => {
          throw new Error('ENOENT');
        },
        write: () => {
          throw new Error('EACCES');
        },
        remove: () => {},
      },
    });
    expect(loginItem?.set(true)).toBe(false);
  });
});

describe('windowsLaunchPath', () => {
  it('is the app itself when Squirrel did not install it', () => {
    expect(windowsLaunchPath(VERSIONED, () => false)).toBe(VERSIONED);
    expect(windowsLaunchPath(VERSIONED, (file) => file !== STUB)).toBe(
      VERSIONED,
    );
  });
});

describe('removeLoginItemOnUninstall', () => {
  it('removes the item only while the app is uninstalled', () => {
    const { app } = setUp();
    for (const command of ['--squirrel-updated', '--hidden']) {
      removeLoginItemOnUninstall([VERSIONED, command, '0.9.0'], app, NAME);
    }
    removeLoginItemOnUninstall([VERSIONED], app, NAME);
    expect(app.setLoginItemSettings).not.toHaveBeenCalled();
    const argv = [VERSIONED, '--squirrel-uninstall', '0.9.0'];
    removeLoginItemOnUninstall(argv, app, NAME);
    expect(app.setLoginItemSettings).toHaveBeenCalledExactlyOnceWith({
      openAtLogin: false,
      name: NAME,
    });
    app.setLoginItemSettings.mockImplementation(() => {
      throw new Error('no registry');
    });
    expect(() => removeLoginItemOnUninstall(argv, app, NAME)).not.toThrow();
  });
});

describe('startsHidden', () => {
  it('knows a start by the computer', () => {
    const app = {
      getLoginItemSettings: () => ({
        openAtLogin: true,
        wasOpenedAtLogin: true,
      }),
      setLoginItemSettings: vi.fn(),
    };
    expect(startsHidden(['app', '--hidden'], 'win32', app)).toBe(true);
    expect(startsHidden(['app'], 'win32', app)).toBe(false);
    expect(startsHidden(['app'], 'darwin', app)).toBe(true);
  });
});

describe('createLoginItemOffer', () => {
  function offerWith({ on = false, stored = undefined as string | undefined }) {
    const state = { stored };
    const offer = vi.fn((shown: () => void) => shown());
    const captures = createLoginItemOffer({
      loginItem: { isOn: () => on },
      read: () => state.stored,
      write: (text) => {
        state.stored = text;
      },
      offer,
    });
    return { captures, offer, state };
  }

  it('comes once, after the third capture', () => {
    const { captures, offer } = offerWith({});
    captures.captured();
    captures.captured();
    expect(offer).not.toHaveBeenCalled();
    captures.captured();
    expect(offer).toHaveBeenCalledTimes(1);
    captures.captured();
    expect(offer).toHaveBeenCalledTimes(1);
  });

  it('comes again when it could not be shown', () => {
    const { captures, offer } = offerWith({ stored: '2' });
    offer.mockImplementationOnce(() => {});
    captures.captured();
    captures.captured();
    captures.captured();
    expect(offer).toHaveBeenCalledTimes(2);
  });

  it('does not come when it is on already, or cannot be done', () => {
    const { captures, offer, state } = offerWith({ on: true, stored: '2' });
    captures.captured();
    expect(offer).not.toHaveBeenCalled();
    expect(state.stored).toBe('offered');
    const write = vi.fn();
    const none = { loginItem: undefined, read: () => '2', write, offer };
    createLoginItemOffer(none).captured();
    expect(write).not.toHaveBeenCalled();
    expect(offer).not.toHaveBeenCalled();
  });

  it('counts from the start when the file is damaged', () => {
    const { captures, state } = offerWith({ stored: 'x-1' });
    captures.captured();
    expect(state.stored).toBe('1');
  });
});
