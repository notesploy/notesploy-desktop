import { describe, expect, it, vi } from 'vitest';
import {
  buildTrayMenuTemplate,
  createTray,
  setTrayMenu,
  TRAY_TOOLTIP,
  trayTooltip,
  type NativeImageLike,
  type TrayLike,
  type TrayMenuItem,
  type TrayMenuOptions,
} from './tray';

const DEFAULT_KEYS = 'CommandOrControl+Alt+Shift+N';

function menu(overrides: Partial<TrayMenuOptions> = {}): TrayMenuOptions {
  return {
    platform: 'win32',
    shortcut: DEFAULT_KEYS,
    shortcutWorks: true,
    onOpen: vi.fn(),
    onQuickCapture: vi.fn(),
    onOpenLibrary: vi.fn(),
    onOfflineCopy: vi.fn(),
    onChooseShortcut: vi.fn(),
    onGetNewVersion: vi.fn(),
    onQuit: vi.fn(),
    ...overrides,
  };
}

const labelsOf = (items: TrayMenuItem[]) =>
  items.map((item) => ('label' in item ? item.label : 'sep'));

function submenuOf(items: TrayMenuItem[]) {
  const item = items.find((candidate) => 'submenu' in candidate);
  if (!item || !('submenu' in item)) throw new Error('There is no submenu.');
  return item;
}

describe('buildTrayMenuTemplate', () => {
  it('lists the menu items in order with a separator before Quit', () => {
    const items = buildTrayMenuTemplate(menu());
    expect(labelsOf(items)).toEqual([
      'Open Notesploy',
      'Save copied link',
      'Library',
      'Offline copy…',
      'Quick capture shortcut',
      'sep',
      'Quit Notesploy',
    ]);
    expect(items[5]).toEqual({ type: 'separator' });
  });

  it('shows the quick capture accelerator on the save item only', () => {
    const items = buildTrayMenuTemplate(menu());
    const withAccelerator = items.filter(
      (item) => 'accelerator' in item && item.accelerator,
    );
    expect(withAccelerator).toHaveLength(1);
    expect(withAccelerator[0]).toMatchObject({
      label: 'Save copied link',
      accelerator: DEFAULT_KEYS,
    });
  });

  it.each([{ shortcut: 'off' }, { shortcutWorks: false }])(
    'shows no accelerator with %o',
    (overrides) => {
      const items = buildTrayMenuTemplate(menu(overrides));
      expect(items.some((item) => 'accelerator' in item)).toBe(false);
    },
  );

  it('offers the shortcuts, with the current one marked', () => {
    const options = menu({ shortcut: 'CommandOrControl+Shift+Space' });
    const { submenu } = submenuOf(buildTrayMenuTemplate(options));
    expect(labelsOf(submenu)).toEqual([
      'Ctrl+Alt+Shift+N',
      'Ctrl+Alt+Shift+S',
      'Ctrl+Shift+Space',
      'Ctrl+Shift+F9',
      'Off',
    ]);
    expect(submenu.map((item) => 'checked' in item && item.checked)).toEqual([
      false,
      false,
      true,
      false,
      false,
    ]);
    const last = submenu[4];
    if ('click' in last) last.click();
    expect(options.onChooseShortcut).toHaveBeenCalledExactlyOnceWith('off');
  });

  it('says when the shortcut does not work', () => {
    const items = buildTrayMenuTemplate(menu({ shortcutWorks: false }));
    expect(submenuOf(items).label).toBe('Quick capture shortcut (not working)');
  });

  it('puts a new version first', () => {
    const options = menu({ newVersion: '0.9.0-alpha.4' });
    const items = buildTrayMenuTemplate(options);
    expect(labelsOf(items).slice(0, 3)).toEqual([
      'Get version 0.9.0-alpha.4…',
      'sep',
      'Open Notesploy',
    ]);
    const [first] = items;
    if ('click' in first) first.click();
    expect(options.onGetNewVersion).toHaveBeenCalledTimes(1);
  });

  it('wires each item to its callback', () => {
    const cb = menu();
    const items = buildTrayMenuTemplate(cb);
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

  it('does not call the user offline when there is a network', () => {
    expect(trayTooltip({ offline: true, networkUp: true, waiting: 2 })).toBe(
      'Notesploy (can’t connect, 2 changes waiting)',
    );
    expect(trayTooltip({ offline: true, networkUp: false, waiting: 0 })).toBe(
      'Notesploy (offline)',
    );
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

function fakeTrayDeps(platform: NodeJS.Platform) {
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
      menu: menu({ platform }),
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

  it('can be given a new menu later', () => {
    const deps = fakeTrayDeps('win32');
    const tray = createTray(deps.options);
    setTrayMenu(tray, deps.Menu, menu({ newVersion: '1.0.0' }));
    expect(deps.trayInstance.setContextMenu).toHaveBeenCalledTimes(2);
    expect(deps.Menu.buildFromTemplate).toHaveBeenLastCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Get version 1.0.0…' }),
      ]),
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
    for (const platform of ['win32', 'linux'] as const) {
      const deps = fakeTrayDeps(platform);
      createTray(deps.options);
      expect(deps.trayInstance.on).toHaveBeenCalledWith(
        'click',
        deps.options.menu.onOpen,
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
