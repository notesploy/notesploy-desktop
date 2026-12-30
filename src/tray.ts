import path from 'node:path';
import type { DesktopSettings } from './desktop-settings';
import {
  SHORTCUT_OFF,
  shortcutChoices,
  shortcutLabel,
} from './shortcut-setting';

// Electron-free tray builders. createTray takes the Electron classes as parameters so the
// menu and icon rules can be unit-tested without Electron.

export const TRAY_TOOLTIP = 'Notesploy';

export interface TrayMenuCallbacks {
  onInstallUpdate(): void;
  onReview(): void;
  onOpen(): void;
  onQuickCapture(): void;
  onChooseShortcut(choice: string): void;
  onRecordShortcut(): void;
  onOpenLibrary(): void;
  onOfflineCopy(): void;
  onOpenSettings(): void;
  onStartAtLogin(on: boolean): void;
  onKeepRunning(on: boolean): void;
  onCheckForUpdates(): void;
  onKeyboardShortcuts(): void;
  onSendFeedback(): void;
  onQuit(): void;
}

export interface TrayMenuOptions extends TrayMenuCallbacks {
  platform: NodeJS.Platform;
  /** The version that runs. */
  version: string;
  /** An accelerator, or SHORTCUT_OFF. */
  shortcut: string;
  /** False when another app has these keys. */
  shortcutWorks: boolean;
  update: DesktopSettings['update'];
  /** False while the auto-updater is still fetching the new version. */
  canInstall: boolean;
  /** Changes that have not been sent yet, and those that need a decision. */
  waiting: number;
  attention: number;
  /** Null where this install cannot do it. */
  startAtLogin: boolean | null;
  keepRunning: boolean | null;
}

export type TrayMenuItem =
  | { type: 'separator' }
  | { label: string; enabled: false }
  | { label: string; accelerator?: string; click: () => void }
  | {
      label: string;
      type: 'radio' | 'checkbox';
      checked: boolean;
      click: () => void;
    }
  | { label: string; submenu: TrayMenuItem[] };

const changes = (count: number) =>
  `${count} ${count === 1 ? 'change' : 'changes'}`;

/** What needs the user, first in the menu. Usually nothing. */
function newsItems(options: TrayMenuOptions): TrayMenuItem[] {
  const { update, attention } = options;
  const items: TrayMenuItem[] = [];
  if (update.state === 'ready') {
    items.push({
      label:
        update.version === null
          ? 'Restart to update'
          : `Restart to update to ${update.version}`,
      click: options.onInstallUpdate,
    });
  } else if (update.state === 'available' && options.canInstall) {
    items.push({
      label: `Download version ${update.version}…`,
      click: options.onInstallUpdate,
    });
  }
  if (attention > 0) {
    items.push({
      label: `Review ${changes(attention)}…`,
      click: options.onReview,
    });
  }
  return items;
}

function shortcutItem(options: TrayMenuOptions): TrayMenuItem {
  const { platform, shortcut } = options;
  return {
    label: options.shortcutWorks
      ? 'Quick capture shortcut'
      : 'Quick capture shortcut (not working)',
    submenu: [
      ...shortcutChoices(shortcut).map((choice) => ({
        label: shortcutLabel(choice, platform),
        type: 'radio' as const,
        checked: choice === shortcut,
        click: () => options.onChooseShortcut(choice),
      })),
      { type: 'separator' },
      { label: 'Other keys…', click: options.onRecordShortcut },
    ],
  };
}

function checkbox(
  label: string,
  checked: boolean | null,
  onChange: (on: boolean) => void,
): TrayMenuItem[] {
  if (checked === null) return [];
  return [
    { label, type: 'checkbox', checked, click: () => onChange(!checked) },
  ];
}

export function buildTrayMenuTemplate(
  options: TrayMenuOptions,
): TrayMenuItem[] {
  const { shortcut, shortcutWorks, waiting } = options;
  const hasShortcut = shortcutWorks && shortcut !== SHORTCUT_OFF;
  return [
    ...newsItems(options),
    { label: 'Open Notesploy', click: options.onOpen },
    {
      label: 'Quick capture…',
      ...(hasShortcut ? { accelerator: shortcut } : {}),
      click: options.onQuickCapture,
    },
    shortcutItem(options),
    { label: 'Library', click: options.onOpenLibrary },
    { label: 'Offline copy…', click: options.onOfflineCopy },
    { type: 'separator' },
    { label: 'Settings…', click: options.onOpenSettings },
    ...checkbox(
      'Open when I sign in to this computer',
      options.startAtLogin,
      options.onStartAtLogin,
    ),
    ...checkbox(
      'Keep running when the window is closed',
      options.keepRunning,
      options.onKeepRunning,
    ),
    {
      label: 'Help',
      submenu: [
        { label: `Notesploy ${options.version}`, enabled: false },
        // The Microsoft Store looks for new versions itself.
        ...(options.update.state === 'store'
          ? []
          : [{ label: 'Check for updates', click: options.onCheckForUpdates }]),
        { label: 'Keyboard shortcuts', click: options.onKeyboardShortcuts },
        { label: 'Send feedback…', click: options.onSendFeedback },
      ],
    },
    { type: 'separator' },
    {
      label:
        waiting > 0
          ? `Quit Notesploy (${changes(waiting)} not sent yet)`
          : 'Quit Notesploy',
      click: options.onQuit,
    },
  ];
}

export interface TrayStatus {
  offline: boolean;
  // Changes made on this computer that have not reached the server yet.
  waiting: number;
  // Changes that need a decision.
  attention?: number;
  // The system's view. With `offline`, it tells whose fault it is.
  networkUp?: boolean;
}

// Tooltip for the tray icon, for example 'Notesploy (offline, 2 changes waiting)'.
export function trayTooltip(status: TrayStatus): string {
  const { waiting, attention = 0 } = status;
  const parts: string[] = [];
  if (status.offline) {
    parts.push(status.networkUp ? 'can’t be reached' : 'offline');
  }
  if (waiting > 0) parts.push(`${changes(waiting)} waiting`);
  if (attention > 0) parts.push(`${changes(attention)} to review`);
  return parts.length > 0
    ? `${TRAY_TOOLTIP} (${parts.join(', ')})`
    : TRAY_TOOLTIP;
}

/** Said when the window goes to the tray for the first time. `keys` is empty without a shortcut. */
export function trayHint(platform: NodeJS.Platform, keys: string): string {
  const where =
    platform === 'win32'
      ? 'It is next to the clock, maybe behind the ^ arrow.'
      : 'Its tray icon opens it again.';
  const next =
    keys === ''
      ? 'Click here to open it again.'
      : `Press ${keys} in any app to save what you copied.`;
  return `${where} ${next} To quit, right-click the icon.`;
}

/**
 * The macOS menu bar uses only the shape of an icon, and of the app's own icon that is a plain
 * square. It has a file with the mark alone, and Electron finds the @2x one beside it.
 */
export function trayIconPath(
  platform: NodeJS.Platform,
  iconsDirectory: string,
  appIcon: string,
): string {
  return platform === 'darwin'
    ? path.join(iconsDirectory, 'trayTemplate.png')
    : appIcon;
}

export interface NativeImageLike {
  setTemplateImage(value: boolean): void;
}

export interface TrayLike {
  setToolTip(text: string): void;
  setContextMenu(menu: unknown): void;
  on(event: 'click', listener: () => void): unknown;
  destroy(): void;
}

export interface MenuFactory {
  buildFromTemplate(template: TrayMenuItem[]): unknown;
}

export interface TrayFactoryOptions<I extends NativeImageLike> {
  Tray: new (image: I) => TrayLike;
  Menu: MenuFactory;
  nativeImage: { createFromPath(path: string): I };
  iconPath: string;
  menu: TrayMenuOptions;
}

/** Shows the menu as it should be now. A menu cannot be changed once it is built. */
export function setTrayMenu(
  tray: TrayLike,
  Menu: MenuFactory,
  menu: TrayMenuOptions,
): void {
  tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate(menu)));
}

export function createTray<I extends NativeImageLike>(
  options: TrayFactoryOptions<I>,
): TrayLike {
  const isMac = options.menu.platform === 'darwin';
  const image = options.nativeImage.createFromPath(options.iconPath);
  if (isMac) image.setTemplateImage(true);

  const tray = new options.Tray(image);
  tray.setToolTip(TRAY_TOOLTIP);
  setTrayMenu(tray, options.Menu, options.menu);
  // On macOS a click opens the context menu; elsewhere a click brings the window back.
  if (!isMac) tray.on('click', options.menu.onOpen);
  return tray;
}
