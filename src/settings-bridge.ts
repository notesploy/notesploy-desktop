import {
  SETTINGS_CHANGED_CHANNEL,
  SETTINGS_READ_CHANNEL,
  SETTINGS_RUN_CHANNEL,
  SETTINGS_SET_CHANNEL,
  type DesktopAction,
  type DesktopSettingChange,
  type DesktopSettings,
  type DesktopSettingsBridge,
  type DesktopSettingsReply,
} from './desktop-settings';

// The page's side of the desktop settings, and the checks for what it sends. The preload refuses
// what makes no sense before it leaves the page; the main process checks everything again
// (settings-service.ts).

// Longer than any accelerator.
const MAX_SHORTCUT_LENGTH = 64;

const ACTIONS: ReadonlySet<unknown> = new Set<DesktopAction>([
  'choose-shortcut',
  'update-offline-copy',
  'review-changes',
  'check-for-updates',
  'install-update',
  'quick-capture',
]);

/** Returns a change that is made of nothing but a known name and a value of the right kind. */
export function parseSettingChange(
  value: unknown,
): DesktopSettingChange | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  if (Object.keys(value).length !== 2) return undefined;
  const { name, value: wanted } = value as { name?: unknown; value?: unknown };
  switch (name) {
    case 'shortcut':
      return typeof wanted === 'string' && wanted.length <= MAX_SHORTCUT_LENGTH
        ? { name, value: wanted }
        : undefined;
    case 'startAtLogin':
    case 'keepRunning':
    case 'offlineCopy':
      return typeof wanted === 'boolean' ? { name, value: wanted } : undefined;
    default:
      return undefined;
  }
}

export function parseDesktopAction(value: unknown): DesktopAction | undefined {
  return ACTIONS.has(value) ? (value as DesktopAction) : undefined;
}

export const NOT_ALLOWED: DesktopSettingsReply = {
  ok: false,
  message: 'This cannot be changed here.',
};

type ChangeListener = (event: unknown, settings: DesktopSettings) => void;

/** Electron's ipcRenderer, reduced to what is used here. */
export interface SettingsIpc {
  invoke(channel: string, value?: unknown): Promise<unknown>;
  on(channel: string, listener: ChangeListener): unknown;
  removeListener(channel: string, listener: ChangeListener): unknown;
}

export function createSettingsBridge(ipc: SettingsIpc): DesktopSettingsBridge {
  return {
    read: () =>
      ipc.invoke(SETTINGS_READ_CHANNEL) as Promise<DesktopSettings | null>,
    async set(change) {
      const checked = parseSettingChange(change);
      if (!checked) return NOT_ALLOWED;
      return (await ipc.invoke(
        SETTINGS_SET_CHANNEL,
        checked,
      )) as DesktopSettingsReply;
    },
    async run(action) {
      const checked = parseDesktopAction(action);
      if (!checked) return NOT_ALLOWED;
      return (await ipc.invoke(
        SETTINGS_RUN_CHANNEL,
        checked,
      )) as DesktopSettingsReply;
    },
    onChange(listener) {
      if (typeof listener !== 'function') return () => {};
      // The page gets the values only, never the event with its way back to the main process.
      const forward: ChangeListener = (_event, settings) => listener(settings);
      ipc.on(SETTINGS_CHANGED_CHANNEL, forward);
      return () => {
        ipc.removeListener(SETTINGS_CHANGED_CHANNEL, forward);
      };
    },
  };
}
