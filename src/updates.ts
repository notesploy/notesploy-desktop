import type { DesktopSettings } from './desktop-settings';
import type { NewestVersion, NewVersion } from './update-notice';

// Electron-free: what is known about a newer version, whoever found it. The auto-updater
// (updater.ts) downloads finished versions by itself; the others are fetched by hand
// (update-notice.ts). No box ever opens on its own: there is one notification for each version,
// and then an item in the tray menu and in Settings.

export interface AutoUpdaterLike {
  on(
    event:
      | 'checking-for-update'
      | 'update-available'
      | 'update-not-available'
      | 'error',
    listener: () => void,
  ): unknown;
  checkForUpdates(): void;
  quitAndInstall(): void;
}

export interface UpdatesOptions {
  currentVersion: string;
  /** The Microsoft Store updates its own installs. */
  isStoreInstall: boolean;
  autoUpdater: AutoUpdaterLike;
  /** Looks for a newer version now. Rejects when there is no answer. */
  lookNow(): Promise<NewestVersion | undefined>;
  openUrl(url: string): void;
  /** Has every page save, and runs this once the app may end. */
  leaveFor(restart: () => void): void;
  notify(title: string, body: string, onClick: () => void): void;
  /** What state() returns has changed. */
  onChange(): void;
}

export type UpdateAnswer =
  | { state: 'store' | 'current' | 'unknown' }
  /** `version` is undefined when the release has a name without a number. */
  | { state: 'ready'; version: string | undefined }
  | { state: 'available'; version: string; isFile: boolean }
  /** The auto-updater is fetching it. */
  | { state: 'downloading'; version: string };

export type InstallReply = { ok: true } | { ok: false; message: string };

export interface AnswerText {
  message: string;
  detail: string;
  /** The button that goes on from here, if there is something to do. */
  action?: string;
}

export function createUpdates(options: UpdatesOptions) {
  const { autoUpdater } = options;
  // 'off' until the auto-updater has checked once. Before that it does not know where to look.
  let phase: 'off' | 'idle' | 'busy' = 'off';
  let ready: { version: string | undefined } | undefined;
  let offered: NewVersion | undefined;
  let downloading: NewestVersion | undefined;

  // What the auto-updater does not get can still be fetched by hand.
  const giveUpWaiting = () => {
    phase = 'idle';
    if (!downloading) return;
    offered = downloading;
    downloading = undefined;
    options.onChange();
  };
  autoUpdater.on('checking-for-update', () => {
    phase = 'busy';
  });
  autoUpdater.on('update-available', () => {
    phase = 'busy';
  });
  autoUpdater.on('update-not-available', giveUpWaiting);
  autoUpdater.on('error', giveUpWaiting);

  const answer = (): UpdateAnswer => {
    if (options.isStoreInstall) return { state: 'store' };
    if (ready) return { state: 'ready', version: ready.version };
    if (downloading) {
      return { state: 'downloading', version: downloading.version };
    }
    return offered
      ? { state: 'available', version: offered.version, isFile: offered.isFile }
      : { state: 'current' };
  };

  function install(): InstallReply {
    if (ready) {
      options.leaveFor(() => autoUpdater.quitAndInstall());
      return { ok: true };
    }
    if (downloading) {
      return {
        ok: false,
        message: `Notesploy ${downloading.version} is still being downloaded. You’ll get a notification when it is ready.`,
      };
    }
    if (!offered) return { ok: false, message: 'You have the newest version.' };
    options.openUrl(offered.url);
    return { ok: true };
  }

  return {
    answer,

    /** The same for the Settings page. */
    state(): DesktopSettings['update'] {
      const now = answer();
      switch (now.state) {
        case 'ready':
          return { state: 'ready', version: now.version ?? null };
        case 'available':
          return { state: 'available', version: now.version };
        case 'downloading':
          return {
            state: 'available',
            version: now.version,
            downloading: true,
          };
        case 'store':
          return { state: 'store', version: null };
        default:
          return { state: 'current', version: null };
      }
    },

    /** A version that has to be fetched by hand, or none any more. */
    found(version: NewVersion | undefined, isNews: boolean): void {
      offered = version;
      options.onChange();
      if (!version || !isNews || ready) return;
      options.notify(
        `Notesploy ${version.version} is available`,
        version.isFile
          ? 'Click to download it, then open the file to update. You can also find it in the tray menu.'
          : 'Click to open the download page. You can also find it in the tray menu.',
        install,
      );
    },

    /** The auto-updater has it on this computer. */
    downloaded(version: string | undefined): void {
      phase = 'idle';
      downloading = undefined;
      const isKnown = ready !== undefined && ready.version === version;
      ready = { version };
      options.onChange();
      if (isKnown) return;
      options.notify(
        version === undefined
          ? 'An update for Notesploy is ready'
          : `Notesploy ${version} is ready`,
        'Click to restart and use it. Otherwise it is installed the next time you open Notesploy.',
        install,
      );
    },

    /** Restarts into the new version, or fetches it. */
    install,

    /** The user wants to know now. */
    async check(): Promise<UpdateAnswer> {
      if (options.isStoreInstall || ready) return answer();
      let newest: NewestVersion | undefined;
      try {
        newest = await options.lookNow();
      } catch {
        return ready ? answer() : { state: 'unknown' };
      }
      if (ready || !newest) return answer();
      if (newest.installsItself && phase !== 'off') {
        if (!downloading) {
          downloading = newest;
          options.onChange();
        }
        // Asked again while it is at it, the auto-updater would download it twice.
        if (phase === 'idle') autoUpdater.checkForUpdates();
      } else if (newest.installsItself) {
        offered = newest;
        options.onChange();
      }
      return answer();
    },

    /** The answer in words, for people who asked from the tray menu. */
    describe(now: UpdateAnswer): AnswerText {
      switch (now.state) {
        case 'ready':
          return {
            message:
              now.version === undefined
                ? 'An update is ready'
                : `Notesploy ${now.version} is ready`,
            detail:
              'Restart to use it. Otherwise it is installed the next time you open Notesploy.',
            action: 'Restart now',
          };
        case 'available':
          return {
            message: `Notesploy ${now.version} is available`,
            detail: now.isFile
              ? 'Download it, then open the file to update.'
              : 'The download page has the file for your computer.',
            action: now.isFile ? 'Download' : 'Open the download page',
          };
        case 'downloading':
          return {
            message: `Notesploy ${now.version} is being downloaded`,
            detail: 'You’ll get a notification when it is ready.',
          };
        case 'store':
          return {
            message: 'The Microsoft Store keeps Notesploy up to date',
            detail: `This is version ${options.currentVersion}.`,
          };
        case 'unknown':
          return {
            message: 'Notesploy could not look for a new version',
            detail: 'Check your connection, then try again.',
          };
        default:
          return {
            message: 'You have the newest version',
            detail: `This is Notesploy ${options.currentVersion}.`,
          };
      }
    },
  };
}

export type Updates = ReturnType<typeof createUpdates>;
