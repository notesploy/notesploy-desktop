import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  buildTrayMenuTemplate,
  createTray,
  setTrayMenu,
  TRAY_TOOLTIP,
  trayHint,
  trayIconPath,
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
    version: '0.9.0-beta.1',
    shortcut: DEFAULT_KEYS,
    shortcutWorks: true,
    update: { state: 'current', version: null },
    canInstall: true,
    waiting: 0,
    attention: 0,
    startAtLogin: false,
    keepRunning: true,
    onInstallUpdate: vi.fn(),
    onReview: vi.fn(),
    onOpen: vi.fn(),
    onQuickCapture: vi.fn(),
    onChooseShortcut: vi.fn(),
    onRecordShortcut: vi.fn(),
    onOpenLibrary: vi.fn(),
    onOfflineCopy: vi.fn(),
    onOpenSettings: vi.fn(),
    onStartAtLogin: vi.fn(),
    onKeepRunning: vi.fn(),
    onCheckForUpdates: vi.fn(),
    onKeyboardShortcuts: vi.fn(),
    onSendFeedback: vi.fn(),
    onQuit: vi.fn(),
    ...overrides,
  };
}

const labelsOf = (items: TrayMenuItem[]) =>
  items.map((item) => ('label' in item ? item.label : 'sep'));

function itemOf(items: TrayMenuItem[], label: string) {
  const item = items.find(
    (candidate) => 'label' in candidate && candidate.label.startsWith(label),
  );
  if (!item || !('label' in item)) throw new Error(`There is no ${label}.`);
  return item;
}

function submenuOf(items: TrayMenuItem[], label = 'Quick capture shortcut') {
  const item = itemOf(items, label);
  if (!('submenu' in item)) throw new Error(`${label} has no submenu.`);
  return item;
}

function press(items: TrayMenuItem[], label: string) {
  const item = itemOf(items, label);
  if (!('click' in item)) throw new Error(`${label} does nothing.`);
  item.click();
}

describe('buildTrayMenuTemplate', () => {
  it('lists the menu items in order', () => {
    const items = buildTrayMenuTemplate(menu());
    expect(labelsOf(items)).toEqual([
      'Open Notesploy',
      'Quick capture…',
      'Quick capture shortcut',
      'Library',
      'Offline copy…',
      'sep',
      'Settings…',
      'Open when I sign in to this computer',
      'Keep running when the window is closed',
      'Help',
      'sep',
      'Quit Notesploy',
    ]);
    expect(labelsOf(submenuOf(items, 'Help').submenu)).toEqual([
      'Notesploy 0.9.0-beta.1',
      'Check for updates',
      'Keyboard shortcuts',
      'Send feedback…',
    ]);
  });

  it('shows the keys beside quick capture only', () => {
    const items = buildTrayMenuTemplate(menu());
    const withAccelerator = items.filter(
      (item) => 'accelerator' in item && item.accelerator,
    );
    expect(withAccelerator).toHaveLength(1);
    expect(withAccelerator[0]).toMatchObject({
      label: 'Quick capture…',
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
      'sep',
      'Other keys…',
    ]);
    expect(
      submenu.slice(0, 5).map((item) => 'checked' in item && item.checked),
    ).toEqual([false, false, true, false, false]);
    press(submenu, 'Off');
    expect(options.onChooseShortcut).toHaveBeenCalledExactlyOnceWith('off');
    press(submenu, 'Other keys…');
    expect(options.onRecordShortcut).toHaveBeenCalledTimes(1);
  });

  it('shows recorded keys as the current choice', () => {
    const items = buildTrayMenuTemplate(
      menu({ shortcut: 'CommandOrControl+Shift+K' }),
    );
    expect(submenuOf(items).submenu[0]).toMatchObject({
      label: 'Ctrl+Shift+K',
      checked: true,
    });
  });

  it('says when the shortcut does not work', () => {
    const items = buildTrayMenuTemplate(menu({ shortcutWorks: false }));
    expect(submenuOf(items).label).toBe('Quick capture shortcut (not working)');
  });

  it('puts an update first, then the changes to review', () => {
    const options = menu({
      update: { state: 'ready', version: '1.0.1' },
      attention: 1,
    });
    const items = buildTrayMenuTemplate(options);
    expect(labelsOf(items).slice(0, 3)).toEqual([
      'Restart to update to 1.0.1',
      'Review 1 change…',
      'Open Notesploy',
    ]);
    press(items, 'Restart to update');
    press(items, 'Review');
    expect(options.onInstallUpdate).toHaveBeenCalledTimes(1);
    expect(options.onReview).toHaveBeenCalledTimes(1);
  });

  it('offers a version to download, but not one that is on its way', () => {
    const update = { state: 'available', version: '0.9.0-beta.2' } as const;
    const first = (overrides: Partial<TrayMenuOptions>) =>
      labelsOf(buildTrayMenuTemplate(menu(overrides)))[0];
    expect(first({ update })).toBe('Download version 0.9.0-beta.2…');
    expect(first({ update, canInstall: false })).toBe('Open Notesploy');
    expect(first({ update: { state: 'ready', version: null } })).toBe(
      'Restart to update',
    );
  });

  it('says what has not been sent yet where the user quits', () => {
    const last = (waiting: number) =>
      labelsOf(buildTrayMenuTemplate(menu({ waiting }))).at(-1);
    expect(last(1)).toBe('Quit Notesploy (1 change not sent yet)');
    expect(last(2)).toBe('Quit Notesploy (2 changes not sent yet)');
  });

  it('turns the two settings on and off', () => {
    const options = menu({ startAtLogin: false, keepRunning: true });
    const items = buildTrayMenuTemplate(options);
    expect(itemOf(items, 'Open when')).toMatchObject({
      type: 'checkbox',
      checked: false,
    });
    press(items, 'Open when');
    press(items, 'Keep running');
    expect(options.onStartAtLogin).toHaveBeenCalledExactlyOnceWith(true);
    expect(options.onKeepRunning).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('leaves out what this install cannot do', () => {
    const items = buildTrayMenuTemplate(
      menu({
        startAtLogin: null,
        keepRunning: null,
        update: { state: 'store', version: null },
      }),
    );
    const labels = labelsOf(items);
    expect(labels).not.toContain('Open when I sign in to this computer');
    expect(labels).not.toContain('Keep running when the window is closed');
    expect(labelsOf(submenuOf(items, 'Help').submenu)).not.toContain(
      'Check for updates',
    );
  });

  it('wires each item to its callback', () => {
    const cb = menu();
    const items = buildTrayMenuTemplate(cb);
    const help = submenuOf(items, 'Help').submenu;
    for (const item of [...items, ...help]) {
      if ('click' in item) item.click();
    }
    for (const callback of [
      cb.onOpen,
      cb.onQuickCapture,
      cb.onOpenLibrary,
      cb.onOfflineCopy,
      cb.onOpenSettings,
      cb.onCheckForUpdates,
      cb.onKeyboardShortcuts,
      cb.onSendFeedback,
      cb.onQuit,
    ]) {
      expect(callback).toHaveBeenCalledTimes(1);
    }
  });
});

describe('trayHint', () => {
  it('says where the app is, what for, and how to quit it', () => {
    expect(trayHint('win32', 'Ctrl+Alt+Shift+N')).toBe(
      'It is next to the clock, maybe behind the ^ arrow. Press Ctrl+Alt+Shift+N in any app to save what you copied. To quit, right-click the icon.',
    );
    const linux = trayHint('linux', '');
    expect(linux).not.toContain('^');
    expect(linux).not.toContain('Press');
  });
});

describe('trayIconPath', () => {
  it('uses the mark alone in the macOS menu bar', () => {
    expect(trayIconPath('win32', '/icons', '/icons/app.ico')).toBe(
      '/icons/app.ico',
    );
    expect(trayIconPath('darwin', '/icons', '/icons/app.png')).toBe(
      path.join('/icons', 'trayTemplate.png'),
    );
  });

  it.each([
    ['trayTemplate.png', 16],
    ['trayTemplate@2x.png', 32],
  ])('%s is %i pixels wide and high', (name, size) => {
    const png = readFileSync(path.join('assets', 'icons', name));
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size]);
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

  it('counts the changes that need a decision', () => {
    expect(trayTooltip({ offline: false, waiting: 0, attention: 2 })).toBe(
      'Notesploy (2 changes to review)',
    );
  });
});

function fakeImage() {
  return { setTemplateImage: vi.fn<NativeImageLike['setTemplateImage']>() };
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
    setTrayMenu(tray, deps.Menu, menu({ waiting: 1 }));
    expect(deps.trayInstance.setContextMenu).toHaveBeenCalledTimes(2);
    expect(deps.Menu.buildFromTemplate).toHaveBeenLastCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Quit Notesploy (1 change not sent yet)',
        }),
      ]),
    );
  });

  it('uses the icon file as-is on Windows and Linux', () => {
    const deps = fakeTrayDeps('linux');
    createTray(deps.options);
    expect(deps.nativeImage.createFromPath).toHaveBeenCalledWith(
      '/icons/notesploy.png',
    );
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

  it('uses a template image on macOS and does not bind click', () => {
    const deps = fakeTrayDeps('darwin');
    createTray(deps.options);
    expect(deps.loaded.setTemplateImage).toHaveBeenCalledWith(true);
    expect(deps.Tray).toHaveBeenCalledWith(deps.loaded);
    expect(deps.trayInstance.on).not.toHaveBeenCalled();
  });
});
