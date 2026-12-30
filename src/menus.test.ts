import type { ContextMenuParams, MenuItemConstructorOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import {
  buildAppMenuTemplate,
  buildContextMenuTemplate,
  HELP_URL,
} from './menus';

type Item = MenuItemConstructorOptions;

function appOptions(
  overrides: Partial<Parameters<typeof buildAppMenuTemplate>[0]> = {},
) {
  return {
    platform: 'darwin' as NodeJS.Platform,
    isPackaged: true,
    appName: 'Notesploy',
    onPrint: vi.fn(),
    onQuickCapture: vi.fn(),
    onOfflineCopy: vi.fn(),
    onOpenSettings: vi.fn(),
    onBack: vi.fn(),
    onForward: vi.fn(),
    onReload: vi.fn(),
    onFind: vi.fn(),
    onFindNext: vi.fn(),
    onFindPrevious: vi.fn(),
    onZoom: vi.fn(),
    onOpenLink: vi.fn(),
    onKeyboardShortcuts: vi.fn(),
    onSendFeedback: vi.fn(),
    ...overrides,
  };
}

function contextOptions(
  overrides: Partial<Parameters<typeof buildContextMenuTemplate>[1]> = {},
) {
  return {
    isPackaged: true,
    isOwnLink: (url: string) => url.startsWith('https://app.notesploy.com/'),
    onOpenOwnLink: vi.fn(),
    onOpenInNewWindow: vi.fn(),
    spellingLanguages: (): Item[] => [],
    onOpenLink: vi.fn(),
    onCopyLink: vi.fn(),
    onInspect: vi.fn(),
    onCopyImage: vi.fn(),
    onReplaceMisspelling: vi.fn(),
    onAddToDictionary: vi.fn(),
    ...overrides,
  };
}

const NO_EDIT_FLAGS = {
  canUndo: false,
  canRedo: false,
  canCut: false,
  canCopy: false,
  canPaste: false,
  canDelete: false,
  canSelectAll: false,
  canEditRichly: false,
};

function params(overrides: Record<string, unknown> = {}): ContextMenuParams {
  return {
    x: 10,
    y: 20,
    linkURL: '',
    mediaType: 'none',
    isEditable: false,
    misspelledWord: '',
    dictionarySuggestions: [],
    editFlags: { ...NO_EDIT_FLAGS },
    ...overrides,
  } as unknown as ContextMenuParams;
}

// Calls an item's click handler; the tests only care about the injected callback.
function press(item: Item | undefined) {
  if (!item?.click) throw new Error('item has no click handler');
  (item.click as () => void)();
}

function find(
  items: Item[],
  match: { label?: string; role?: string },
): Item | undefined {
  for (const item of items) {
    if (
      (match.label === undefined || item.label === match.label) &&
      (match.role === undefined || item.role === match.role)
    ) {
      return item;
    }
    if (item.submenu) {
      const nested = find(item.submenu as Item[], match);
      if (nested) return nested;
    }
  }
  return undefined;
}

function labels(items: Item[]): string[] {
  return items.map((item) => item.label ?? item.role ?? item.type ?? '');
}

describe('buildAppMenuTemplate on macOS', () => {
  it('has the standard app, file, edit, view, window and help menus', () => {
    const template = buildAppMenuTemplate(appOptions());
    expect(labels(template)).toEqual([
      'Notesploy',
      'File',
      'editMenu',
      'View',
      'windowMenu',
      'Help',
    ]);
  });

  it('puts About, Settings, hide and quit in the app menu', () => {
    const template = buildAppMenuTemplate(appOptions());
    const app = template[0].submenu as Item[];
    expect(find(app, { role: 'about' })).toBeDefined();
    expect(find(app, { role: 'hide' })).toBeDefined();
    expect(find(app, { role: 'hideOthers' })).toBeDefined();
    expect(find(app, { role: 'quit' })).toBeDefined();
    expect(find(app, { label: 'Settings…' })?.accelerator).toBe('Cmd+,');
  });

  it('opens settings through the injected callback', () => {
    const options = appOptions();
    const template = buildAppMenuTemplate(options);
    press(find(template, { label: 'Settings…' }));
    expect(options.onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('shows Check for updates only when a callback is provided', () => {
    const without = buildAppMenuTemplate(appOptions());
    expect(find(without, { label: 'Check for updates…' })).toBeUndefined();

    const onCheckForUpdates = vi.fn();
    const withUpdates = buildAppMenuTemplate(appOptions({ onCheckForUpdates }));
    press(find(withUpdates, { label: 'Check for updates…' }));
    expect(onCheckForUpdates).toHaveBeenCalledTimes(1);
  });

  it('wires File items to quick capture, close and print', () => {
    const options = appOptions();
    const template = buildAppMenuTemplate(options);
    press(find(template, { label: 'Quick capture…' }));
    expect(options.onQuickCapture).toHaveBeenCalledTimes(1);
    expect(find(template, { role: 'close' })).toBeDefined();
    const print = find(template, { label: 'Print…' });
    expect(print?.accelerator).toBe('CmdOrCtrl+P');
    press(print);
    expect(options.onPrint).toHaveBeenCalledTimes(1);
  });

  it('keeps the edit role so copy, paste, undo and select all work', () => {
    const template = buildAppMenuTemplate(appOptions());
    expect(find(template, { role: 'editMenu' })).toBeDefined();
  });

  it('includes reload, zoom and fullscreen in the view menu', () => {
    const onReload = vi.fn();
    const onZoom = vi.fn();
    const options = appOptions({ onReload, onZoom });
    const view = find(buildAppMenuTemplate(options), { label: 'View' }) as Item;
    const items = view.submenu as Item[];
    expect(find(items, { role: 'togglefullscreen' })).toBeDefined();
    for (const [label, key] of [
      ['Reload', 'CmdOrCtrl+R'],
      ['Force reload', 'CmdOrCtrl+Shift+R'],
      ['Actual size', 'CmdOrCtrl+0'],
      ['Zoom in', 'CmdOrCtrl+='],
      ['Zoom out', 'CmdOrCtrl+-'],
    ]) {
      const item = find(items, { label });
      expect(item?.accelerator).toBe(key);
      press(item);
    }
    expect(onReload.mock.calls).toEqual([[false], [true]]);
    expect(onZoom.mock.calls).toEqual([['reset'], ['in'], ['out']]);
  });

  it('steps through the matches with Cmd+G and with F3', () => {
    const options = appOptions();
    const view = find(buildAppMenuTemplate(options), { label: 'View' }) as Item;
    const items = view.submenu as Item[];
    const byKey = (key: string) =>
      items.find((item) => item.accelerator === key);
    expect(byKey('CmdOrCtrl+G')?.label).toBe('Find next');
    expect(byKey('CmdOrCtrl+Shift+G')?.label).toBe('Find previous');
    for (const key of ['CmdOrCtrl+G', 'F3']) press(byKey(key));
    expect(options.onFindNext).toHaveBeenCalledTimes(2);
    for (const key of ['CmdOrCtrl+Shift+G', 'Shift+F3']) press(byKey(key));
    expect(options.onFindPrevious).toHaveBeenCalledTimes(2);
    expect(byKey('F3')?.visible).toBe(false);
  });

  it('opens the find bar from the View menu with Cmd+F', () => {
    const options = appOptions();
    const view = find(buildAppMenuTemplate(options), { label: 'View' }) as Item;
    const item = find(view.submenu as Item[], { label: 'Find in page…' });
    expect(item?.accelerator).toBe('CmdOrCtrl+F');
    press(item);
    expect(options.onFind).toHaveBeenCalledTimes(1);
  });

  it('goes back and forward with the Mac bracket keys', () => {
    const options = appOptions();
    const template = buildAppMenuTemplate(options);
    const back = find(template, { label: 'Back' });
    const forward = find(template, { label: 'Forward' });
    expect(back?.accelerator).toBe('Cmd+[');
    expect(forward?.accelerator).toBe('Cmd+]');
    press(back);
    expect(options.onBack).toHaveBeenCalledTimes(1);
    expect(options.onForward).not.toHaveBeenCalled();
    press(forward);
    expect(options.onForward).toHaveBeenCalledTimes(1);
  });

  it('keeps Settings out of the File menu, where the app menu has it', () => {
    const file = find(buildAppMenuTemplate(appOptions()), {
      label: 'File',
    }) as Item;
    expect(
      find(file.submenu as Item[], { label: 'Settings…' }),
    ).toBeUndefined();
  });

  it.each(['win32', 'darwin', 'linux'] as const)(
    'has only items that Electron accepts on %s',
    (platform) => {
      const check = (items: Item[]) => {
        for (const item of items) {
          expect(
            item.label !== undefined ||
              item.role !== undefined ||
              item.type === 'separator',
            JSON.stringify(item),
          ).toBe(true);
          if (Array.isArray(item.submenu)) check(item.submenu);
        }
      };
      check(buildAppMenuTemplate(appOptions({ platform })));
    },
  );

  it('adds hidden zoom keys for Shift and the number pad', () => {
    const options = appOptions();
    const view = find(buildAppMenuTemplate(options), { label: 'View' }) as Item;
    for (const [key, step] of [
      ['CmdOrCtrl+Plus', 'in'],
      ['CmdOrCtrl+numadd', 'in'],
      ['CmdOrCtrl+numsub', 'out'],
      ['CmdOrCtrl+num0', 'reset'],
    ]) {
      const item = (view.submenu as Item[]).find(
        ({ accelerator }) => accelerator === key,
      );
      expect(item).toMatchObject({
        visible: false,
        acceleratorWorksWhenHidden: true,
      });
      press(item);
      expect(options.onZoom).toHaveBeenLastCalledWith(step);
    }
  });

  it('hides toggleDevTools in packaged builds and shows it in development', () => {
    const packaged = buildAppMenuTemplate(appOptions({ isPackaged: true }));
    expect(find(packaged, { role: 'toggleDevTools' })).toBeUndefined();

    const dev = buildAppMenuTemplate(appOptions({ isPackaged: false }));
    expect(find(dev, { role: 'toggleDevTools' })).toBeDefined();
  });

  it('opens help in the browser, and the shortcuts and feedback in the app', () => {
    const options = appOptions();
    const template = buildAppMenuTemplate(options);
    press(find(template, { label: 'Notesploy help' }));
    expect(options.onOpenLink).toHaveBeenCalledExactlyOnceWith(HELP_URL);
    expect(HELP_URL).toBe('https://notesploy.com/support');
    press(find(template, { label: 'Keyboard shortcuts' }));
    expect(options.onKeyboardShortcuts).toHaveBeenCalledTimes(1);
    press(find(template, { label: 'Send feedback…' }));
    expect(options.onSendFeedback).toHaveBeenCalledTimes(1);
  });

  it('has no reload keys of other systems', () => {
    const view = find(buildAppMenuTemplate(appOptions()), {
      label: 'View',
    }) as Item;
    const keys = (view.submenu as Item[]).map((item) => item.accelerator);
    expect(keys).not.toContain('F5');
  });
});

describe('buildAppMenuTemplate on Windows and Linux', () => {
  it.each(['win32', 'linux'] as const)(
    'sets file, edit and view menus only on %s',
    (platform) => {
      const template = buildAppMenuTemplate(appOptions({ platform }));
      expect(labels(template)).toEqual(['File', 'editMenu', 'View']);
    },
  );

  it.each(['win32', 'linux'] as const)(
    'opens Settings from the File menu with Ctrl+, on %s',
    (platform) => {
      const options = appOptions({ platform });
      const settings = find(buildAppMenuTemplate(options), {
        label: 'Settings…',
      });
      expect(settings?.accelerator).toBe('CmdOrCtrl+,');
      press(settings);
      expect(options.onOpenSettings).toHaveBeenCalledTimes(1);
    },
  );

  it('goes back and forward with Alt and the arrow keys', () => {
    const template = buildAppMenuTemplate(appOptions({ platform: 'win32' }));
    expect(find(template, { label: 'Back' })?.accelerator).toBe('Alt+Left');
    expect(find(template, { label: 'Forward' })?.accelerator).toBe('Alt+Right');
  });

  it('still drives Print, quick capture and zoom accelerators', () => {
    const options = appOptions({ platform: 'win32', isPackaged: false });
    const template = buildAppMenuTemplate(options);
    expect(find(template, { label: 'Print…' })?.accelerator).toBe(
      'CmdOrCtrl+P',
    );
    expect(find(template, { label: 'Zoom in' })?.accelerator).toBe(
      'CmdOrCtrl+=',
    );
    expect(find(template, { role: 'toggleDevTools' })).toBeDefined();
    press(find(template, { label: 'Quick capture…' }));
    press(find(template, { label: 'Print…' }));
    expect(options.onQuickCapture).toHaveBeenCalledTimes(1);
    expect(options.onPrint).toHaveBeenCalledTimes(1);
  });

  it.each(['win32', 'linux'] as const)(
    'reloads with F5 as well, as a browser does, on %s',
    (platform) => {
      const options = appOptions({ platform });
      const view = find(buildAppMenuTemplate(options), {
        label: 'View',
      }) as Item;
      for (const [key, ignoringCache] of [
        ['F5', false],
        ['CmdOrCtrl+F5', true],
      ]) {
        const item = (view.submenu as Item[]).find(
          ({ accelerator }) => accelerator === key,
        );
        expect(item?.visible).toBe(false);
        press(item);
        expect(options.onReload).toHaveBeenLastCalledWith(ignoringCache);
      }
    },
  );

  it('can be quit with Ctrl+Q on Linux, where there may be no tray', () => {
    const quitOn = (platform: NodeJS.Platform) =>
      find(buildAppMenuTemplate(appOptions({ platform })), { role: 'quit' });
    expect(quitOn('linux')).toMatchObject({
      label: 'Quit Notesploy',
      accelerator: 'Ctrl+Q',
    });
    expect(quitOn('win32')).toBeUndefined();
  });

  it('hides toggleDevTools in packaged Windows builds', () => {
    const template = buildAppMenuTemplate(
      appOptions({ platform: 'win32', isPackaged: true }),
    );
    expect(find(template, { role: 'toggleDevTools' })).toBeUndefined();
  });
});

describe('buildAppMenuTemplate on every platform', () => {
  it.each(['darwin', 'win32', 'linux'] as const)(
    'offers the offline copy, and quick capture with a key of its own, on %s',
    (platform) => {
      const options = appOptions({ platform });
      const template = buildAppMenuTemplate(options);
      press(find(template, { label: 'Offline copy…' }));
      expect(options.onOfflineCopy).toHaveBeenCalledTimes(1);
      const capture = find(template, { label: 'Quick capture…' });
      expect(capture?.accelerator).toBe('CmdOrCtrl+N');
    },
  );

  it.each(['darwin', 'win32', 'linux'] as const)(
    'uses each accelerator once on %s',
    (platform) => {
      const template = buildAppMenuTemplate(appOptions({ platform }));
      const keys = template
        .flatMap((menu) => (menu.submenu as Item[] | undefined) ?? [])
        .flatMap((item) => item.accelerator ?? []);
      expect(new Set(keys).size).toBe(keys.length);
    },
  );
});

describe('buildContextMenuTemplate', () => {
  it('returns an empty list when nothing applies in a packaged build', () => {
    expect(buildContextMenuTemplate(params(), contextOptions())).toEqual([]);
  });

  it('offers Inspect only in unpackaged builds and passes the cursor position', () => {
    expect(
      buildContextMenuTemplate(params(), contextOptions({ isPackaged: true })),
    ).toEqual([]);

    const options = contextOptions({ isPackaged: false });
    const items = buildContextMenuTemplate(params(), options);
    press(find(items, { label: 'Inspect element' }));
    expect(options.onInspect).toHaveBeenCalledWith(10, 20);
  });

  it('shows spelling suggestions and Add to dictionary in editable fields', () => {
    const options = contextOptions();
    const items = buildContextMenuTemplate(
      params({
        isEditable: true,
        misspelledWord: 'notsploy',
        dictionarySuggestions: ['Notesploy', 'notesploy'],
        editFlags: {
          ...NO_EDIT_FLAGS,
          canCut: true,
          canCopy: true,
          canPaste: true,
          canSelectAll: true,
        },
      }),
      options,
    );
    expect(labels(items).slice(0, 4)).toEqual([
      'Notesploy',
      'notesploy',
      'Add to dictionary',
      'separator',
    ]);
    press(find(items, { label: 'Notesploy' }));
    expect(options.onReplaceMisspelling).toHaveBeenCalledWith('Notesploy');
    press(find(items, { label: 'Add to dictionary' }));
    expect(options.onAddToDictionary).toHaveBeenCalledWith('notsploy');
  });

  it('says so when there are no suggestions', () => {
    const items = buildContextMenuTemplate(
      params({ isEditable: true, misspelledWord: 'xqzt' }),
      contextOptions(),
    );
    expect(labels(items).slice(0, 2)).toEqual([
      'No suggestions',
      'Add to dictionary',
    ]);
    expect(items[0].enabled).toBe(false);
  });

  it('offers the spelling languages in editable fields, where there are any', () => {
    const languages: Item[] = [{ label: 'German', type: 'checkbox' }];
    const options = contextOptions({ spellingLanguages: () => languages });
    const field = params({ isEditable: true, spellcheckEnabled: true });
    const items = buildContextMenuTemplate(field, options);
    expect(items.at(-1)).toEqual({ label: 'Spelling', submenu: languages });
    const unchecked = params({ isEditable: true, spellcheckEnabled: false });
    for (const other of [params(), unchecked]) {
      expect(
        find(buildContextMenuTemplate(other, options), { label: 'Spelling' }),
      ).toBeUndefined();
    }
    expect(
      find(buildContextMenuTemplate(field, contextOptions()), {
        label: 'Spelling',
      }),
    ).toBeUndefined();
  });

  it('skips spelling items when the field is not editable', () => {
    const items = buildContextMenuTemplate(
      params({
        misspelledWord: 'notsploy',
        dictionarySuggestions: ['Notesploy'],
      }),
      contextOptions(),
    );
    expect(find(items, { label: 'Add to dictionary' })).toBeUndefined();
    expect(find(items, { label: 'Notesploy' })).toBeUndefined();
  });

  it('enables cut, copy, paste and select all in editable fields from editFlags', () => {
    const items = buildContextMenuTemplate(
      params({
        isEditable: true,
        editFlags: {
          ...NO_EDIT_FLAGS,
          canCut: false,
          canCopy: true,
          canPaste: true,
          canSelectAll: true,
        },
      }),
      contextOptions(),
    );
    expect(find(items, { role: 'cut' })?.enabled).toBe(false);
    expect(find(items, { role: 'copy' })?.enabled).toBe(true);
    expect(find(items, { role: 'paste' })?.enabled).toBe(true);
    expect(find(items, { label: 'Paste as plain text' })).toMatchObject({
      role: 'pasteAndMatchStyle',
      enabled: true,
    });
    expect(find(items, { role: 'selectAll' })?.enabled).toBe(true);
  });

  it('starts with undo and redo in editable fields, based on editFlags', () => {
    const items = buildContextMenuTemplate(
      params({
        isEditable: true,
        editFlags: { ...NO_EDIT_FLAGS, canUndo: true },
      }),
      contextOptions(),
    );
    expect(labels(items)).toEqual([
      'undo',
      'redo',
      'separator',
      'cut',
      'copy',
      'paste',
      'Paste as plain text',
      'selectAll',
    ]);
    expect(find(items, { role: 'undo' })?.enabled).toBe(true);
    expect(find(items, { role: 'redo' })?.enabled).toBe(false);
  });

  it('offers only copy and select all on read-only content, based on editFlags', () => {
    const items = buildContextMenuTemplate(
      params({ editFlags: { ...NO_EDIT_FLAGS, canCopy: true } }),
      contextOptions(),
    );
    expect(find(items, { role: 'copy' })).toBeDefined();
    expect(find(items, { role: 'undo' })).toBeUndefined();
    expect(find(items, { role: 'redo' })).toBeUndefined();
    expect(find(items, { role: 'cut' })).toBeUndefined();
    expect(find(items, { role: 'paste' })).toBeUndefined();
    expect(find(items, { role: 'selectAll' })).toBeUndefined();
  });

  it('adds open and copy link items for links with the right URL', () => {
    const options = contextOptions();
    const url = 'https://example.com/article';
    const items = buildContextMenuTemplate(params({ linkURL: url }), options);
    press(find(items, { label: 'Open link in browser' }));
    press(find(items, { label: 'Copy link address' }));
    expect(options.onOpenLink).toHaveBeenCalledWith(url);
    expect(options.onCopyLink).toHaveBeenCalledWith(url);
  });

  it('opens the app’s own links in the app, or in a window beside it', () => {
    const options = contextOptions();
    const url = 'https://app.notesploy.com/threads/1';
    const items = buildContextMenuTemplate(params({ linkURL: url }), options);
    expect(labels(items)).toEqual([
      'Open link',
      'Open link in new window',
      'Copy link address',
    ]);
    press(find(items, { label: 'Open link' }));
    expect(options.onOpenOwnLink).toHaveBeenCalledWith(url);
    press(find(items, { label: 'Open link in new window' }));
    expect(options.onOpenInNewWindow).toHaveBeenCalledWith(url);
    expect(options.onOpenLink).not.toHaveBeenCalled();
  });

  it.each([
    'javascript:alert(1)',
    'file:///C:/Users/secret.txt',
    'notesploy-desktop://open?path=/library',
  ])('does not offer Open link in browser for %s', (url) => {
    const items = buildContextMenuTemplate(
      params({ linkURL: url }),
      contextOptions(),
    );
    expect(find(items, { label: 'Open link in browser' })).toBeUndefined();
    expect(find(items, { label: 'Copy link address' })).toBeDefined();
  });

  it('offers Open link in browser for mailto links', () => {
    const items = buildContextMenuTemplate(
      params({ linkURL: 'mailto:hello@example.com' }),
      contextOptions(),
    );
    expect(find(items, { label: 'Open link in browser' })).toBeDefined();
  });

  it('adds Copy image only for image media, with the cursor position', () => {
    const options = contextOptions();
    const items = buildContextMenuTemplate(
      params({ mediaType: 'image' }),
      options,
    );
    press(find(items, { label: 'Copy image' }));
    expect(options.onCopyImage).toHaveBeenCalledWith(10, 20);

    const video = buildContextMenuTemplate(
      params({ mediaType: 'video' }),
      contextOptions(),
    );
    expect(find(video, { label: 'Copy image' })).toBeUndefined();
  });

  it('separates groups without leading or trailing separators', () => {
    const items = buildContextMenuTemplate(
      params({ linkURL: 'https://example.com', mediaType: 'image' }),
      contextOptions({ isPackaged: false }),
    );
    const types = items.map((item) => item.type ?? 'item');
    expect(types[0]).not.toBe('separator');
    expect(types[types.length - 1]).not.toBe('separator');
    for (let i = 1; i < types.length; i += 1) {
      expect(types[i] === 'separator' && types[i - 1] === 'separator').toBe(
        false,
      );
    }
  });
});
