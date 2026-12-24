import type {
  IUpdateElectronAppOptions,
  UpdateSourceType,
} from 'update-electron-app';

// Electron-free core of the auto-update setup. main.ts passes the real
// update-electron-app function and its UpdateSourceType value in; tests pass fakes.
// Updates come from public GitHub Releases through update.electronjs.org.

export const UPDATE_REPO = 'notesploy/notesploy-desktop';
export const UPDATE_INTERVAL = '1 hour';

// update-electron-app only serves Squirrel.Windows and macOS (ZIP) feeds. Linux
// packages (deb and rpm) are updated by reinstalling a newer package.
const UPDATE_PLATFORMS: readonly NodeJS.Platform[] = ['win32', 'darwin'];

export interface UpdaterLogger {
  log(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface StartAutoUpdatesOptions {
  isPackaged: boolean;
  isStoreInstall: boolean;
  platform: NodeJS.Platform;
  updateElectronApp: (options: IUpdateElectronAppOptions) => unknown;
  updateSourceType: UpdateSourceType.ElectronPublicUpdateService;
  log: UpdaterLogger;
}

// Starts periodic update checks for packaged Windows and macOS builds. Returns
// whether checks were started. Development runs, Microsoft Store installs and Linux
// packages never check.
export function startAutoUpdates(options: StartAutoUpdatesOptions): boolean {
  if (!options.isPackaged) return false;
  // The Microsoft Store updates its own installs.
  if (options.isStoreInstall) return false;
  if (!UPDATE_PLATFORMS.includes(options.platform)) {
    options.log.info(`Auto-updates are off on ${options.platform}.`);
    return false;
  }

  try {
    options.updateElectronApp({
      updateSource: {
        type: options.updateSourceType,
        repo: UPDATE_REPO,
      },
      updateInterval: UPDATE_INTERVAL,
      notifyUser: true,
      logger: options.log,
    });
    return true;
  } catch (error) {
    // Updates are optional. The app keeps running if the updater cannot start.
    const reason = error instanceof Error ? error.message : String(error);
    options.log.error(`Auto-updates could not start: ${reason}`);
    return false;
  }
}
