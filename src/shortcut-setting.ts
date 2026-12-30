import {
  QUICK_CAPTURE_ACCELERATOR,
  registerQuickCaptureShortcut,
  type GlobalShortcutLike,
  type QuickCaptureShortcut,
} from './quick-capture';
import { checkShortcut, keysLabel } from './shortcut-keys';

// Electron-free setting for the quick capture shortcut: which keys it uses, and whether they work.
// Another app can own a combination, so there are a few to choose from, and any other safe one can
// be recorded (shortcut-window.ts).

export const SHORTCUT_OFF = 'off';
// No Ctrl+Alt with a letter alone: that is AltGr on some Windows layouts and types a character.
export const SHORTCUT_CHOICES: readonly string[] = [
  QUICK_CAPTURE_ACCELERATOR,
  'CommandOrControl+Alt+Shift+S',
  'CommandOrControl+Shift+Space',
  'CommandOrControl+Shift+F9',
  SHORTCUT_OFF,
];

/** The keys as they are written on the keyboard, for example 'Ctrl+Alt+Shift+N'. */
export function shortcutLabel(
  choice: string,
  platform: NodeJS.Platform,
): string {
  return choice === SHORTCUT_OFF ? 'Off' : keysLabel(choice, platform);
}

/** What the menus offer: the usual combinations, and the user's own if it is none of them. */
export function shortcutChoices(current: string): readonly string[] {
  return SHORTCUT_CHOICES.includes(current)
    ? SHORTCUT_CHOICES
    : [current, ...SHORTCUT_CHOICES];
}

export interface ShortcutSettingOptions {
  globalShortcut: GlobalShortcutLike;
  onTrigger(): void;
  /** The stored choice, or undefined when there is none. */
  read(): string | undefined;
  write(choice: string): void;
  platform?: NodeJS.Platform;
}

export interface ShortcutSetting {
  choice(): string;
  /** False when another app has the keys. */
  isWorking(): boolean;
  /**
   * Changes the keys. Returns false, and leaves everything as it was, when another app has the
   * new ones or they are not safe to use.
   */
  choose(choice: string): boolean;
  /** Whether these keys could be had now. Nothing changes. */
  isFree(choice: string): boolean;
  /** Lets go of the keys while new ones are recorded, so that pressing them does nothing. */
  pause(): void;
  resume(): void;
  unregister(): void;
}

export function createShortcutSetting(
  options: ShortcutSettingOptions,
): ShortcutSetting {
  const { globalShortcut, onTrigger, platform = process.platform } = options;
  const isAllowed = (keys: string) =>
    SHORTCUT_CHOICES.includes(keys) || checkShortcut(keys, platform).ok;
  const stored = options.read()?.trim();
  let choice =
    stored !== undefined && isAllowed(stored)
      ? stored
      : QUICK_CAPTURE_ACCELERATOR;

  // Undefined when the keys could not be had. Switched off, there is nothing to register.
  function register(wanted: string): QuickCaptureShortcut | undefined {
    if (wanted === SHORTCUT_OFF) return { registered: true, unregister() {} };
    const shortcut = registerQuickCaptureShortcut({
      globalShortcut,
      accelerator: wanted,
      onTrigger,
    });
    return shortcut.registered ? shortcut : undefined;
  }
  let active = register(choice);
  let paused = false;

  return {
    choice: () => choice,
    isWorking: () => active !== undefined,
    choose(wanted) {
      if (!isAllowed(wanted)) return false;
      // Chosen once more: worth another try if the other app is gone by now.
      if (wanted === choice && active && !paused) return true;
      const next = register(wanted);
      if (!next) return false;
      active?.unregister();
      active = next;
      paused = false;
      choice = wanted;
      options.write(wanted);
      return true;
    },
    isFree(wanted) {
      if (!isAllowed(wanted)) return false;
      if (wanted === choice && active && !paused) return true;
      const attempt = register(wanted);
      attempt?.unregister();
      return attempt !== undefined;
    },
    pause() {
      if (paused) return;
      paused = true;
      active?.unregister();
    },
    resume() {
      if (!paused) return;
      paused = false;
      active = register(choice);
    },
    unregister() {
      active?.unregister();
      active = undefined;
      paused = false;
    },
  };
}
