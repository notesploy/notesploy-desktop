import {
  SHORTCUT_CHOICES,
  SHORTCUT_OFF,
  shortcutLabel,
} from './shortcut-setting';

// Electron-free tray builders. createTray takes the Electron classes as parameters so the
// menu and icon rules can be unit-tested without Electron.

export const TRAY_TOOLTIP = 'Notesploy';
const MAC_TRAY_ICON_SIZE = 16;

export interface TrayMenuCallbacks {
  onOpen(): void;
  onQuickCapture(): void;
  onOpenLibrary(): void;
  onOfflineCopy(): void;
  onChooseShortcut(choice: string): void;
  onGetNewVersion(): void;
  onQuit(): void;
}

export interface TrayMenuOptions extends TrayMenuCallbacks {
  platform: NodeJS.Platform;
  /** One of SHORTCUT_CHOICES. */
  shortcut: string;
  /** False when another app has these keys. */
  shortcutWorks: boolean;
  /** A version that has to be installed by hand, if there is one. */
  newVersion?: string;
}

export type TrayMenuItem =
  | { type: 'separator' }
  | { label: string; accelerator?: string; click: () => void }
  | { label: string; type: 'radio'; checked: boolean; click: () => void }
  | { label: string; submenu: TrayMenuItem[] };

export function buildTrayMenuTemplate(
  options: TrayMenuOptions,
): TrayMenuItem[] {
  const { platform, shortcut, shortcutWorks, newVersion } = options;
  const hasShortcut = shortcutWorks && shortcut !== SHORTCUT_OFF;
  return [
    ...(newVersion === undefined
      ? []
      : ([
          {
            label: `Get version ${newVersion}…`,
            click: options.onGetNewVersion,
          },
          { type: 'separator' },
        ] satisfies TrayMenuItem[])),
    { label: 'Open Notesploy', click: options.onOpen },
    {
      label: 'Save copied link',
      ...(hasShortcut ? { accelerator: shortcut } : {}),
      click: options.onQuickCapture,
    },
    { label: 'Library', click: options.onOpenLibrary },
    { label: 'Offline copy…', click: options.onOfflineCopy },
    {
      label: shortcutWorks
        ? 'Quick capture shortcut'
        : 'Quick capture shortcut (not working)',
      submenu: SHORTCUT_CHOICES.map((choice) => ({
        label: shortcutLabel(choice, platform),
        type: 'radio' as const,
        checked: choice === shortcut,
        click: () => options.onChooseShortcut(choice),
      })),
    },
    { type: 'separator' },
    { label: 'Quit Notesploy', click: options.onQuit },
  ];
}

export interface TrayStatus {
  offline: boolean;
  // The computer has a network, so it is Notesploy that does not answer.
  networkUp?: boolean;
  // Changes made on this computer that have not reached the server yet.
  waiting: number;
}

// Tooltip for the tray icon, for example 'Notesploy (offline, 2 changes waiting)'.
export function trayTooltip({
  offline,
  networkUp,
  waiting,
}: TrayStatus): string {
  const parts: string[] = [];
  if (offline) parts.push(networkUp ? 'can’t connect' : 'offline');
  if (waiting > 0) {
    parts.push(`${waiting} ${waiting === 1 ? 'change' : 'changes'} waiting`);
  }
  return parts.length > 0
    ? `${TRAY_TOOLTIP} (${parts.join(', ')})`
    : TRAY_TOOLTIP;
}

export interface NativeImageLike {
  resize(size: { width: number; height: number }): this;
  setTemplateImage(value: boolean): void;
}

export interface TrayLike {
  setToolTip(text: string): void;
  setContextMenu(menu: unknown): void;
  on(event: 'click', listener: () => void): unknown;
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
  let image = options.nativeImage.createFromPath(options.iconPath);
  if (isMac) {
    // macOS menu bar icons must be small monochrome templates; the PNG is resized here.
    // A dedicated monochrome template asset would look better than a resized colour icon.
    image = image.resize({
      width: MAC_TRAY_ICON_SIZE,
      height: MAC_TRAY_ICON_SIZE,
    });
    image.setTemplateImage(true);
  }

  const tray = new options.Tray(image);
  tray.setToolTip(TRAY_TOOLTIP);
  setTrayMenu(tray, options.Menu, options.menu);
  // On macOS a click opens the context menu; elsewhere a click brings the window back.
  if (!isMac) tray.on('click', options.menu.onOpen);
  return tray;
}
