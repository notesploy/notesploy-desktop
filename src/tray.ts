// Electron-free tray builders. createTray takes the Electron classes as parameters so the
// menu and icon rules can be unit-tested without Electron.

export const TRAY_TOOLTIP = 'Notesploy';
const MAC_TRAY_ICON_SIZE = 16;

export interface TrayMenuCallbacks {
  onOpen(): void;
  onQuickCapture(): void;
  onOpenLibrary(): void;
  onOfflineCopy(): void;
  onQuit(): void;
}

export interface TrayMenuOptions extends TrayMenuCallbacks {
  quickCaptureAccelerator: string;
}

export type TrayMenuItem =
  | { type: 'separator' }
  | { label: string; accelerator?: string; click: () => void };

export function buildTrayMenuTemplate(
  options: TrayMenuOptions,
): TrayMenuItem[] {
  return [
    { label: 'Open Notesploy', click: options.onOpen },
    {
      label: 'Save copied link',
      accelerator: options.quickCaptureAccelerator,
      click: options.onQuickCapture,
    },
    { label: 'Library', click: options.onOpenLibrary },
    { label: 'Offline copy…', click: options.onOfflineCopy },
    { type: 'separator' },
    { label: 'Quit Notesploy', click: options.onQuit },
  ];
}

export interface TrayStatus {
  offline: boolean;
  // Changes made on this computer that have not reached the server yet.
  waiting: number;
}

// Tooltip for the tray icon, for example 'Notesploy (offline, 2 changes waiting)'.
export function trayTooltip({ offline, waiting }: TrayStatus): string {
  const parts: string[] = [];
  if (offline) parts.push('offline');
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

export interface TrayFactoryOptions<
  I extends NativeImageLike,
> extends TrayMenuCallbacks {
  Tray: new (image: I) => TrayLike;
  Menu: { buildFromTemplate(template: TrayMenuItem[]): unknown };
  nativeImage: { createFromPath(path: string): I };
  iconPath: string;
  platform: string;
  quickCaptureAccelerator: string;
}

export function createTray<I extends NativeImageLike>(
  options: TrayFactoryOptions<I>,
): TrayLike {
  const isMac = options.platform === 'darwin';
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
  tray.setContextMenu(
    options.Menu.buildFromTemplate(
      buildTrayMenuTemplate({
        onOpen: options.onOpen,
        onQuickCapture: options.onQuickCapture,
        onOpenLibrary: options.onOpenLibrary,
        onOfflineCopy: options.onOfflineCopy,
        onQuit: options.onQuit,
        quickCaptureAccelerator: options.quickCaptureAccelerator,
      }),
    ),
  );
  // On macOS a click opens the context menu; elsewhere a click brings the window back.
  if (!isMac) tray.on('click', options.onOpen);
  return tray;
}
