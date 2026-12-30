import path from 'node:path';
import type { LoginItemSettings, Settings } from 'electron';

// Electron-free "Open when I sign in to this computer". The app then starts without a window, so
// quick capture works from the first minute.
//
// Windows: Squirrel puts every version in a folder of its own (app-1.0.0) and a small program with
// the app's name one folder up, which starts the newest one and passes its arguments on. The login
// item has to name that program, or it would go on starting the version it was made with.

/** Start in the background, without showing the window. */
export const HIDDEN_FLAG = '--hidden';

export interface LoginItemApp {
  getLoginItemSettings(options?: {
    path?: string;
    args?: string[];
  }): Pick<LoginItemSettings, 'openAtLogin'> &
    Partial<Pick<LoginItemSettings, 'launchItems' | 'wasOpenedAtLogin'>>;
  setLoginItemSettings(settings: Settings): void;
}

export interface LoginItemFiles {
  exists(file: string): boolean;
  read(file: string): string;
  /** Creates the folder when needed. */
  write(file: string, contents: string): void;
  remove(file: string): void;
}

export interface LoginItemOptions {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  /** The Microsoft Store package would need a startup task in its manifest. */
  isStoreInstall: boolean;
  execPath: string;
  app: LoginItemApp;
  files: LoginItemFiles;
  /** The name of the item in the Windows registry. */
  windowsName: string;
  /** Where Linux desktops look for programs to start: ~/.config/autostart. */
  autostartFolder: string;
}

export interface LoginItem {
  isOn(): boolean;
  /** Returns whether it is now as asked. */
  set(on: boolean): boolean;
}

/** The program that starts the app on Windows, whichever version is installed by then. */
export function windowsLaunchPath(
  execPath: string,
  exists: (file: string) => boolean,
): string {
  const { dirname, basename, join } = path.win32;
  const parent = dirname(dirname(execPath));
  const stub = join(parent, basename(execPath));
  return exists(join(parent, 'Update.exe')) && exists(stub) ? stub : execPath;
}

/** An argument of a desktop entry's Exec key, by the rules of the Desktop Entry Specification. */
function execArgument(text: string): string {
  const quoted = text.replace(/["`$\\]/g, '\\$&').replaceAll('%', '%%');
  // The value as a whole is a string, in which a backslash is written twice.
  return `"${quoted}"`.replaceAll('\\', '\\\\');
}

function autostartEntry(execPath: string): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Notesploy',
    'Comment=Start Notesploy in the background',
    `Exec=${execArgument(execPath)} ${HIDDEN_FLAG}`,
    // Ignored once the app has been uninstalled.
    `TryExec=${execPath.replaceAll('\\', '\\\\')}`,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');
}

/** Undefined where this install cannot start with the computer. Then nothing offers it. */
export function createLoginItem(
  options: LoginItemOptions,
): LoginItem | undefined {
  const { app, files, platform, execPath } = options;
  if (!options.isPackaged || options.isStoreInstall) return undefined;

  if (platform === 'win32') {
    const item = {
      path: windowsLaunchPath(execPath, files.exists),
      args: [HIDDEN_FLAG],
    };
    const isOn = () => {
      const { openAtLogin, launchItems = [] } = app.getLoginItemSettings(item);
      // Switched off in the Task Manager or in the Windows settings, the item is still there.
      const isBlocked = launchItems.some(
        ({ name, enabled }) => name === options.windowsName && !enabled,
      );
      return openAtLogin && !isBlocked;
    };
    return {
      isOn,
      set(on) {
        app.setLoginItemSettings({
          ...item,
          name: options.windowsName,
          openAtLogin: on,
        });
        return isOn() === on;
      },
    };
  }

  if (platform === 'darwin') {
    const isOn = () => app.getLoginItemSettings().openAtLogin;
    return {
      isOn,
      set(on) {
        app.setLoginItemSettings({ openAtLogin: on });
        return isOn() === on;
      },
    };
  }

  if (platform === 'linux') {
    const file = path.posix.join(options.autostartFolder, 'notesploy.desktop');
    const isOn = () => {
      try {
        // Desktops switch an entry off with one of these.
        return !/^(?:Hidden=true|X-GNOME-Autostart-enabled=false)\s*$/m.test(
          files.read(file),
        );
      } catch {
        return false;
      }
    };
    return {
      isOn,
      set(on) {
        try {
          if (on) files.write(file, autostartEntry(execPath));
          else files.remove(file);
        } catch {
          // Said below: it is not as asked.
        }
        return isOn() === on;
      },
    };
  }
  return undefined;
}

/**
 * Called while the app is being uninstalled on Windows, or the computer would go on looking for a
 * program that is gone.
 */
export function removeLoginItemOnUninstall(
  argv: readonly string[],
  app: LoginItemApp,
  windowsName: string,
): void {
  if (argv[1] !== '--squirrel-uninstall') return;
  try {
    app.setLoginItemSettings({ openAtLogin: false, name: windowsName });
  } catch {
    // The rest of the uninstall matters more.
  }
}

/** Whether the computer started the app, not the user. */
export function startsHidden(
  argv: readonly string[],
  platform: NodeJS.Platform,
  app: LoginItemApp,
): boolean {
  if (argv.includes(HIDDEN_FLAG)) return true;
  // macOS passes no arguments to a login item.
  return (
    platform === 'darwin' &&
    app.getLoginItemSettings().wasOpenedAtLogin === true
  );
}

/** Quick capture is worth having after a restart once somebody has used it this often. */
export const OFFER_AFTER_CAPTURES = 3;
const OFFERED = 'offered';

export interface LoginItemOfferOptions {
  /** Undefined where the app cannot start with the computer. */
  loginItem: Pick<LoginItem, 'isOn'> | undefined;
  /** The stored count, or undefined when there is none. */
  read(): string | undefined;
  write(text: string): void;
  /** Shows the offer. Calls `shown` once the user has had a chance to see it. */
  offer(shown: () => void): void;
}

/** Offers, once, to open the app at sign-in. */
export function createLoginItemOffer(options: LoginItemOfferOptions) {
  return {
    /** A quick capture was saved. */
    captured(): void {
      const { loginItem, read, write } = options;
      const stored = read()?.trim();
      if (!loginItem || stored === OFFERED) return;
      const before = Number(stored);
      const count = Math.min(
        OFFER_AFTER_CAPTURES,
        (Number.isInteger(before) && before > 0 ? before : 0) + 1,
      );
      write(String(count));
      if (count < OFFER_AFTER_CAPTURES) return;
      // Already chosen in the menu or in Settings: nothing to offer.
      if (loginItem.isOn()) write(OFFERED);
      else options.offer(() => write(OFFERED));
    },
  };
}
