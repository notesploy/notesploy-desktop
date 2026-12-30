// What the web app's Settings page can show and change of this app. The web app keeps the same
// shapes in app/lib/desktop-bridge.ts. Everything here is optional for it: older versions of
// either side meet newer ones of the other.

export interface DesktopSettings {
  /** For example '0.9.0-beta.1'. */
  version: string;
  shortcut: {
    /** An Electron accelerator, or 'off'. */
    choice: string;
    /** The keys as they are written on the keyboard: 'Ctrl+Alt+Shift+N', or 'Off'. */
    label: string;
    /** False when another app has the keys. */
    works: boolean;
    choices: { id: string; label: string }[];
  };
  /** Null where this install cannot do it. */
  startAtLogin: boolean | null;
  /** Whether closing the window leaves the app running. Null on macOS, where it always does. */
  keepRunning: boolean | null;
  offlineCopy: {
    on: boolean;
    /** False until there is one, or when this computer cannot store it encrypted. */
    available: boolean;
    notes: number;
    bytes: number;
    /** Milliseconds since 1970, or null when it has never been completed. */
    syncedAt: number | null;
    updating: boolean;
    /** Changes that have not been sent yet. */
    waiting: number;
    /** Changes that need a decision. */
    attention: number;
  };
  update: {
    /** 'store': the Microsoft Store updates this install. */
    state: 'current' | 'available' | 'ready' | 'store';
    version: string | null;
    /** It is on its way to this computer by itself, so there is nothing to do yet. */
    downloading?: true;
  };
}

/** What `set` accepts. Anything else is refused. */
export type DesktopSettingChange =
  | { name: 'shortcut'; value: string }
  | { name: 'startAtLogin'; value: boolean }
  | { name: 'keepRunning'; value: boolean }
  | { name: 'offlineCopy'; value: boolean };

/** Things to do that have a dialog, a window or a wait of their own. */
export type DesktopAction =
  | 'choose-shortcut'
  | 'update-offline-copy'
  | 'review-changes'
  | 'check-for-updates'
  | 'install-update'
  | 'quick-capture';

export type DesktopSettingsReply =
  | { ok: true; settings: DesktopSettings }
  | { ok: false; message: string };

export interface DesktopSettingsBridge {
  read(): Promise<DesktopSettings | null>;
  set(change: DesktopSettingChange): Promise<DesktopSettingsReply>;
  run(action: DesktopAction): Promise<DesktopSettingsReply>;
  /** Called with the new values whenever one changes. Returns a function that stops it. */
  onChange(listener: (settings: DesktopSettings) => void): () => void;
}

export const SETTINGS_READ_CHANNEL = 'notesploy:settings-read';
export const SETTINGS_SET_CHANNEL = 'notesploy:settings-set';
export const SETTINGS_RUN_CHANNEL = 'notesploy:settings-run';
export const SETTINGS_CHANGED_CHANNEL = 'notesploy:settings-changed';
