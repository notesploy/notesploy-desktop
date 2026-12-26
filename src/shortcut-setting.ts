import {
  QUICK_CAPTURE_ACCELERATOR,
  registerQuickCaptureShortcut,
  type GlobalShortcutLike,
  type QuickCaptureShortcut,
} from './quick-capture';

// Electron-free setting for the quick capture shortcut: which keys it uses, and whether they work.
// Another app can own a combination, so there are a few to choose from.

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
  if (choice === SHORTCUT_OFF) return 'Off';
  const isMac = platform === 'darwin';
  return choice
    .replace('CommandOrControl', isMac ? 'Cmd' : 'Ctrl')
    .replace('Alt', isMac ? 'Option' : 'Alt');
}

export interface ShortcutSettingOptions {
  globalShortcut: GlobalShortcutLike;
  onTrigger(): void;
  /** The stored choice, or undefined when there is none. */
  read(): string | undefined;
  write(choice: string): void;
}

export interface ShortcutSetting {
  choice(): string;
  /** False when another app has the keys. */
  isWorking(): boolean;
  /**
   * Changes the keys. Returns false, and leaves everything as it was, when another app has the
   * new ones.
   */
  choose(choice: string): boolean;
  unregister(): void;
}

export function createShortcutSetting(
  options: ShortcutSettingOptions,
): ShortcutSetting {
  const { globalShortcut, onTrigger } = options;
  const stored = options.read()?.trim();
  let choice =
    stored !== undefined && SHORTCUT_CHOICES.includes(stored)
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

  return {
    choice: () => choice,
    isWorking: () => active !== undefined,
    choose(wanted) {
      if (!SHORTCUT_CHOICES.includes(wanted)) return false;
      // Chosen once more: worth another try if the other app is gone by now.
      if (wanted === choice && active) return true;
      const next = register(wanted);
      if (!next) return false;
      active?.unregister();
      active = next;
      choice = wanted;
      options.write(wanted);
      return true;
    },
    unregister() {
      active?.unregister();
      active = undefined;
    },
  };
}
