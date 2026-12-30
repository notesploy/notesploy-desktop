// Whether a tray icon can be seen. Stock GNOME has no place for one: the icon can be created there
// without an error and is still nowhere, so a window hidden to the tray would be gone for good.
// Desktops with a tray have a program on the session bus that shows the icons. Electron-free.

const WATCHER = 'org.kde.StatusNotifierWatcher';
const BUS = 'org.freedesktop.DBus';

/** The same question for the two tools a Linux desktop may have. */
const QUESTIONS: readonly [command: string, args: readonly string[]][] = [
  [
    'gdbus',
    [
      'call',
      '--session',
      '--dest',
      BUS,
      '--object-path',
      '/org/freedesktop/DBus',
      '--method',
      `${BUS}.NameHasOwner`,
      WATCHER,
    ],
  ],
  [
    'dbus-send',
    [
      '--session',
      '--print-reply',
      `--dest=${BUS}`,
      '/org/freedesktop/DBus',
      `${BUS}.NameHasOwner`,
      `string:${WATCHER}`,
    ],
  ],
];

/** After a sign-in, the app can be there before the desktop is ready. */
export const LOOK_AGAIN_MS: readonly number[] = [2_000, 5_000, 10_000];

export interface TraySupportOptions {
  platform: NodeJS.Platform;
  /** Runs a program and resolves to what it printed. Rejects when it cannot. */
  run(command: string, args: readonly string[]): Promise<string>;
  setTimeout(callback: () => void, ms: number): unknown;
}

async function hasWatcher(run: TraySupportOptions['run']): Promise<boolean> {
  for (const [command, args] of QUESTIONS) {
    try {
      return /\btrue\b/.test(await run(command, args));
    } catch {
      // Not installed, or no session bus. No answer means no tray.
    }
  }
  return false;
}

/**
 * Calls `onAnswer` with whether there is a tray: at once on Windows and macOS, where there always
 * is one. On Linux a "no" may be followed by a "yes" when the desktop is still starting. The last
 * answer comes with `final` set.
 */
export async function lookForTray(
  options: TraySupportOptions,
  onAnswer: (hasTray: boolean, final: boolean) => void,
): Promise<void> {
  if (options.platform !== 'linux') {
    onAnswer(true, true);
    return;
  }
  for (const wait of [...LOOK_AGAIN_MS, undefined]) {
    const found = await hasWatcher(options.run);
    onAnswer(found, found || wait === undefined);
    if (found || wait === undefined) return;
    await new Promise<void>((resolve) => options.setTimeout(resolve, wait));
  }
}
