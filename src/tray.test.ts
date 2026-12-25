import { describe, expect, it, vi } from 'vitest';
import {
  buildTrayMenuTemplate,
  createTray,
  TRAY_TOOLTIP,
  trayTooltip,
  type NativeImageLike,
  type TrayLike,
  type TrayMenuCallbacks,
} from './tray';

function callbacks(): TrayMenuCallbacks {
  return {
    onOpen: vi.fn(),
    onQuickCapture: vi.fn(),
    onOpenLibrary: vi.fn(),
    onOfflineCopy: vi.fn(),
    onQuit: vi.fn(),
  };
}

describe('buildTrayMenuTemplate', () => {
  it('lists the menu items in order with a separator before Quit', () => {
    const items = buildTrayMenuTemplate({
      ...callbacks(),
      quickCaptureAccelerator: 'CommandOrControl+Alt+Shift+N',
    });
    const labels = items.map((item) => ('label' in item ? item.label : 'sep'));
    expect(labels).toEqual([
      'Open Notesploy',
      'Save copied link',
      'Library',
      'Offline copy…',
      'sep',
      'Quit Notesploy',
    ]);
    expect(items[4]).toEqual({ type: 'separator' });
  });

  it('shows the quick capture accelerator on the save item only', () => {
    const items = buildTrayMenuTemplate({
      ...callbacks(),
      quickCaptureAccelerator: 'CommandOrControl+Alt+Shift+N',
    });
    const withAccelerator = items.filter(
      (item) => 'accelerator' in item && item.accelerator,
    );
    expect(withAccelerator).toHaveLength(1);
    expect(withAccelerator[0]).toMatchObject({
      label: 'Save copied link',
      accelerator: 'CommandOrControl+Alt+Shift+N',
    });
  });

  it('wires each item to its callback', () => {
    const cb = callbacks();
    const items = buildTrayMenuTemplate({
      ...cb,
      quickCaptureAccelerator: 'CommandOrControl+Alt+Shift+N',
    });
    for (const item of items) {
      if ('click' in item) item.click();
    }
    expect(cb.onOpen).toHaveBeenCalledTimes(1);
    expect(cb.onQuickCapture).toHaveBeenCalledTimes(1);
    expect(cb.onOpenLibrary).toHaveBeenCalledTimes(1);
    expect(cb.onOfflineCopy).toHaveBeenCalledTimes(1);
    expect(cb.onQuit).toHaveBeenCalledTimes(1);
  });
});

describe('trayTooltip', () => {
  it.each([
    [false, 0, 'Notesploy'],
    [true, 0, 'Notesploy (offline)'],
    [true, 2, 'Notesploy (offline, 2 changes waiting)'],
    [false, 1, 'Notesploy (1 change waiting)'],
  ])('with offline %s and %i waiting is %s', (offline, waiting, expected) => {
    expect(trayTooltip({ offline, waiting })).toBe(expected);
  });
});

function fakeImage(): NativeImageLike & {
  resize: ReturnType<typeof vi.fn>;
  setTemplateImage: ReturnType<typeof vi.fn>;
} {
  const image = {
    resize: vi.fn(() => image),
    setTemplateImage: vi.fn(),
  };
  return image as NativeImageLike & typeof image;
}

function fakeTrayDeps(platform: string) {
  const loaded = fakeImage();
  const nativeImage = {
    createFromPath: vi.fn(() => loaded),
  };
  const trayInstance = {
    setToolTip: vi.fn(),
    setContextMenu: vi.fn(),
    on: vi.fn(),
  };
  const Tray = vi.fn(function () {
    return trayInstance;
  });
  const template = { built: true };
  const Menu = { buildFromTemplate: vi.fn(() => template) };
  return {
    loaded,
    nativeImage,
    trayInstance,
    Tray,
    Menu,
    template,
    options: {
      Tray: Tray as unknown as new (image: NativeImageLike) => TrayLike,
      Menu,
      nativeImage,
      iconPath: '/icons/notesploy.png',
      platform,
      quickCaptureAccelerator: 'CommandOrControl+Alt+Shift+N',
      ...callbacks(),
    },
  };
}

describe('createTray', () => {
  it('sets the tooltip and the context menu', () => {
    const deps = fakeTrayDeps('win32');
    const tray = createTray(deps.options);
    expect(tray).toBe(deps.trayInstance);
    expect(deps.trayInstance.setToolTip).toHaveBeenCalledWith(TRAY_TOOLTIP);
    expect(TRAY_TOOLTIP).toBe('Notesploy');
    expect(deps.Menu.buildFromTemplate).toHaveBeenCalledTimes(1);
    expect(deps.trayInstance.setContextMenu).toHaveBeenCalledWith(
      deps.template,
    );
  });

  it('uses the icon file as-is on Windows and Linux', () => {
    const deps = fakeTrayDeps('linux');
    createTray(deps.options);
    expect(deps.nativeImage.createFromPath).toHaveBeenCalledWith(
      '/icons/notesploy.png',
    );
    expect(deps.loaded.resize).not.toHaveBeenCalled();
    expect(deps.loaded.setTemplateImage).not.toHaveBeenCalled();
  });

  it('opens the app on click on Windows and Linux', () => {
    for (const platform of ['win32', 'linux']) {
      const deps = fakeTrayDeps(platform);
      createTray(deps.options);
      expect(deps.trayInstance.on).toHaveBeenCalledWith(
        'click',
        deps.options.onOpen,
      );
    }
  });

  it('resizes to a 16px template image on macOS and does not bind click', () => {
    const deps = fakeTrayDeps('darwin');
    createTray(deps.options);
    expect(deps.loaded.resize).toHaveBeenCalledWith({ width: 16, height: 16 });
    const resized = deps.loaded.resize.mock.results[0]
      ?.value as typeof deps.loaded;
    expect(resized.setTemplateImage).toHaveBeenCalledWith(true);
    expect(deps.Tray).toHaveBeenCalledWith(resized);
    expect(deps.trayInstance.on).not.toHaveBeenCalled();
  });
});
