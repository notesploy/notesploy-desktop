import type { MenuItemConstructorOptions } from 'electron';
import { keysLabel } from './shortcut-keys';
import { SHORTCUT_OFF } from './shortcut-setting';

// The list behind "Keyboard shortcuts". It is read from the application menu, which Windows and
// Linux do not show, so the two cannot drift apart. Electron-free.

/** Menu items that Electron names itself. The keys are its own defaults, or what people expect. */
const ROLES: Record<string, { label: string; mac?: string; other?: string }> = {
  close: { label: 'Close the window', mac: 'Cmd+W', other: 'Ctrl+W' },
  togglefullscreen: { label: 'Full screen', mac: 'Ctrl+Cmd+F', other: 'F11' },
  quit: { label: 'Quit Notesploy', mac: 'Cmd+Q' },
};

/** Second keys that people know from their browser. In the menu they are hidden, without a name. */
const ALSO: Record<string, string> = {
  Reload: 'F5',
  'Find next': 'F3',
  'Find previous': 'Shift+F3',
};

export interface ShortcutListOptions {
  platform: NodeJS.Platform;
  /** The application menu, as buildAppMenuTemplate makes it. */
  menu: readonly MenuItemConstructorOptions[];
  /** The shortcut that works in every app. */
  quickCapture: { choice: string; works: boolean };
}

function lineFor(
  item: MenuItemConstructorOptions,
  platform: NodeJS.Platform,
): string | undefined {
  // Hidden items are second keys for something that is in the list already.
  if (item.visible === false) return undefined;
  const role = item.role === undefined ? undefined : ROLES[item.role];
  const label = item.label ?? role?.label;
  const keys =
    item.accelerator === undefined
      ? platform === 'darwin'
        ? role?.mac
        : role?.other
      : keysLabel(item.accelerator, platform);
  if (label === undefined || keys === undefined) return undefined;
  const also = platform === 'darwin' ? undefined : ALSO[label];
  return `${label.replace(/…$/, '')}: ${keys}${also ? ` or ${also}` : ''}`;
}

/** One line for each shortcut, for example 'Find in page: Ctrl+F'. */
export function shortcutLines(options: ShortcutListOptions): string[] {
  const { platform, menu, quickCapture } = options;
  const everywhere =
    quickCapture.choice === SHORTCUT_OFF
      ? 'off'
      : `${keysLabel(quickCapture.choice, platform)}${quickCapture.works ? '' : ' (not working, another app has these keys)'}`;
  const items = menu.flatMap(({ submenu }) =>
    Array.isArray(submenu) ? submenu : [],
  );
  return [
    `Quick capture from any app: ${everywhere}`,
    ...items.flatMap((item) => lineFor(item, platform) ?? []),
    // Not a menu item: the page and Chromium decide what a click does.
    `Open a link in a new window: ${platform === 'darwin' ? 'Cmd' : 'Ctrl'}+click`,
  ];
}
