import {
  SETTINGS_READ_CHANNEL,
  SETTINGS_RUN_CHANNEL,
  SETTINGS_SET_CHANNEL,
  type DesktopAction,
  type DesktopSettingChange,
  type DesktopSettings,
  type DesktopSettingsReply,
} from './desktop-settings';
import type { LoginItem } from './login-item';
import type { OfflineMode } from './offline/offline-mode';
import {
  NOT_ALLOWED,
  parseDesktopAction,
  parseSettingChange,
} from './settings-bridge';
import { checkShortcut } from './shortcut-keys';
import {
  SHORTCUT_OFF,
  shortcutChoices,
  shortcutLabel,
  type ShortcutSetting,
} from './shortcut-setting';
import type { Updates } from './updates';

// Electron-free: the settings of this app, for the web app's Settings page and for the tray menu.
// Both go through here, so a choice made in one place shows in the other.

export interface SettingsServiceOptions {
  version: string;
  platform: NodeJS.Platform;
  /** Undefined until the app has started. */
  shortcut(): ShortcutSetting | undefined;
  offline():
    | Pick<OfflineMode, 'keepsCopy' | 'status' | 'summary' | 'updateNow'>
    | undefined;
  /** Turns the offline copy on, or turns it off and deletes it. Remembered for the next start. */
  setKeepCopy(keep: boolean): Promise<void>;
  /** Undefined where the app cannot start with the computer. */
  loginItem: LoginItem | undefined;
  /** Null where closing the window always does the same. */
  keepRunning(): boolean | null;
  setKeepRunning(keep: boolean): void;
  updates: Pick<Updates, 'check' | 'install' | 'state'>;
  recordShortcut(): void;
  reviewChanges(): void;
  quickCapture(): void;
  /** An update of the offline copy that was asked for here has ended. It can take minutes. */
  onCopyUpdated?(isUpdated: boolean): void;
  /** Something is not as it was, whoever changed it. */
  onChange(settings: DesktopSettings): void;
}

const LOGIN_ITEM_REFUSED: Partial<Record<NodeJS.Platform, string>> = {
  darwin:
    'macOS did not allow this. You can allow Notesploy in System Settings, under General and Login Items.',
  win32:
    'Windows did not take this setting. You can try again, or use Settings, Apps, Startup.',
};

const refuse = (message: string): DesktopSettingsReply => ({
  ok: false,
  message,
});

export function createSettingsService(options: SettingsServiceOptions) {
  const { platform, updates, loginItem } = options;
  // An update of the offline copy that was asked for here.
  let updating: Promise<boolean> | undefined;
  let sent: string | undefined;

  function read(): DesktopSettings | null {
    const shortcut = options.shortcut();
    const offline = options.offline();
    if (!shortcut || !offline) return null;
    const { notes, bytes, syncedAt, canStore } = offline.summary();
    const status = offline.status();
    const on = offline.keepsCopy();
    const choice = shortcut.choice();
    return {
      version: options.version,
      shortcut: {
        choice,
        label: shortcutLabel(choice, platform),
        works: shortcut.isWorking(),
        choices: shortcutChoices(choice).map((id) => ({
          id,
          label: shortcutLabel(id, platform),
        })),
      },
      startAtLogin: loginItem ? loginItem.isOn() : null,
      keepRunning: options.keepRunning(),
      offlineCopy: {
        on,
        available: on && canStore,
        notes,
        bytes,
        syncedAt: syncedAt ?? null,
        updating: updating !== undefined || status.updating === true,
        waiting: status.waiting,
        attention: status.attention,
      },
      update: updates.state(),
    };
  }

  /** Tells everybody who shows the settings, if one of them is different now. */
  function changed(): void {
    const settings = read();
    if (!settings) return;
    const text = JSON.stringify(settings);
    if (text === sent) return;
    sent = text;
    options.onChange(settings);
  }

  function done(): DesktopSettingsReply {
    changed();
    const settings = read();
    return settings
      ? { ok: true, settings }
      : refuse('Notesploy is still starting. Try again in a moment.');
  }

  async function apply(
    change: DesktopSettingChange,
  ): Promise<DesktopSettingsReply> {
    switch (change.name) {
      case 'shortcut': {
        const shortcut = options.shortcut();
        if (!shortcut) return done();
        if (change.value !== SHORTCUT_OFF) {
          const check = checkShortcut(change.value, platform);
          if (!check.ok) return refuse(check.message);
        }
        if (shortcut.choose(change.value)) return done();
        const label = (keys: string) => shortcutLabel(keys, platform);
        return refuse(
          shortcut.isWorking()
            ? `Another app already uses ${label(change.value)}. The quick capture shortcut is still ${label(shortcut.choice())}.`
            : `Another app already uses ${label(change.value)}. Choose others.`,
        );
      }
      case 'startAtLogin':
        if (!loginItem) {
          return refuse('Notesploy cannot open by itself on this computer.');
        }
        return loginItem.set(change.value)
          ? done()
          : refuse(
              LOGIN_ITEM_REFUSED[platform] ??
                'This computer did not take the setting. Try again.',
            );
      case 'keepRunning':
        if (options.keepRunning() === null) {
          return refuse('This cannot be changed on this computer.');
        }
        options.setKeepRunning(change.value);
        return done();
      case 'offlineCopy': {
        const offline = options.offline();
        const status = offline?.status();
        const isAllThereIs =
          status?.offline === true && (offline?.summary().notes ?? 0) > 0;
        if (!change.value && isAllThereIs) {
          return refuse(
            `${status.networkUp === true ? 'Can’t reach Notesploy right now' : 'You’re offline'}, and these notes are the only ones you can open. Delete the copy when you’re connected again.`,
          );
        }
        await options.setKeepCopy(change.value);
        return done();
      }
    }
  }

  async function updateCopy(): Promise<DesktopSettingsReply> {
    const offline = options.offline();
    if (!offline) return done();
    if (!offline.keepsCopy()) {
      return refuse('The offline copy is turned off. Turn it on first.');
    }
    updating ??= offline
      .updateNow()
      .finally(() => {
        updating = undefined;
        changed();
      })
      .then((isUpdated) => {
        options.onCopyUpdated?.(isUpdated);
        return isUpdated;
      });
    changed();
    if (await updating) return done();
    const { offline: isOffline, networkUp } = offline.status();
    if (!isOffline) {
      return refuse(
        'The offline copy could not be fully updated. Notesploy will try again by itself.',
      );
    }
    return refuse(
      networkUp === true
        ? 'Can’t reach Notesploy right now. The copy is updated as soon as it can be reached.'
        : 'You’re offline. The copy is updated when you’re back online.',
    );
  }

  async function act(action: DesktopAction): Promise<DesktopSettingsReply> {
    switch (action) {
      case 'choose-shortcut':
        options.recordShortcut();
        return done();
      case 'review-changes':
        options.reviewChanges();
        return done();
      case 'quick-capture':
        options.quickCapture();
        return done();
      case 'update-offline-copy':
        return updateCopy();
      case 'install-update': {
        const reply = updates.install();
        return reply.ok ? done() : reply;
      }
      case 'check-for-updates': {
        const { state } = await updates.check();
        return state === 'unknown'
          ? refuse(
              'Notesploy could not look for a new version. Check your connection, then try again.',
            )
          : done();
      }
    }
  }

  const safely = (reply: Promise<DesktopSettingsReply>) =>
    reply.catch(() => refuse('That did not work. Please try again.'));

  return {
    read,
    changed,
    /** Changes one setting. `value` may come from the page, so it is checked here. */
    async set(value: unknown): Promise<DesktopSettingsReply> {
      const change = parseSettingChange(value);
      return change ? safely(apply(change)) : NOT_ALLOWED;
    },
    async run(value: unknown): Promise<DesktopSettingsReply> {
      const action = parseDesktopAction(value);
      return action ? safely(act(action)) : NOT_ALLOWED;
    },
  };
}

export type SettingsService = ReturnType<typeof createSettingsService>;

export interface SettingsIpcOptions<E> {
  ipcMain: {
    handle(
      channel: string,
      listener: (event: E, value: unknown) => unknown,
    ): void;
  };
  /** True for a message from the top frame of one of Notesploy's own pages. */
  isFromApp(event: E): boolean;
  settings: Pick<SettingsService, 'read' | 'run' | 'set'>;
}

/** Answers the pages of the app, and no others. */
export function answerSettings<E>(options: SettingsIpcOptions<E>): void {
  const { ipcMain, isFromApp, settings } = options;
  ipcMain.handle(SETTINGS_READ_CHANNEL, (event) =>
    isFromApp(event) ? settings.read() : null,
  );
  ipcMain.handle(SETTINGS_SET_CHANNEL, (event, change) =>
    isFromApp(event) ? settings.set(change) : NOT_ALLOWED,
  );
  ipcMain.handle(SETTINGS_RUN_CHANNEL, (event, action) =>
    isFromApp(event) ? settings.run(action) : NOT_ALLOWED,
  );
}
