import type { ContextMenuParams, MenuItemConstructorOptions } from 'electron';
import type { ZoomStep } from './zoom';

export const HELP_URL = 'https://notesploy.com/support';
// For people who are not signed in. Everybody else has the form in Settings.
export const FEEDBACK_EMAIL_URL = 'mailto:support@notesploy.com';

export interface AppMenuOptions {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  appName: string;
  onPrint: () => void;
  onQuickCapture: () => void;
  onOfflineCopy: () => void;
  onOpenSettings: () => void;
  onBack: () => void;
  onForward: () => void;
  onReload: (ignoringCache: boolean) => void;
  onFind: () => void;
  onFindNext: () => void;
  onFindPrevious: () => void;
  onZoom: (step: ZoomStep) => void;
  onOpenLink: (url: string) => void;
  onKeyboardShortcuts: () => void;
  onSendFeedback: () => void;
  onCheckForUpdates?: () => void;
}

export interface ContextMenuOptions {
  isPackaged: boolean;
  // A page that opens in the app and not in the browser.
  isOwnLink: (url: string) => boolean;
  onOpenOwnLink: (url: string) => void;
  onOpenInNewWindow: (url: string) => void;
  // The languages to choose from, for the menu of a text field. Empty where there is no choice.
  spellingLanguages: () => MenuItemConstructorOptions[];
  onOpenLink: (url: string) => void;
  onCopyLink: (url: string) => void;
  onInspect: (x: number, y: number) => void;
  onCopyImage: (x: number, y: number) => void;
  onReplaceMisspelling: (suggestion: string) => void;
  onAddToDictionary: (word: string) => void;
}

// Small helper: drop leading, trailing and repeated separators.
function tidy(
  items: MenuItemConstructorOptions[],
): MenuItemConstructorOptions[] {
  const result: MenuItemConstructorOptions[] = [];
  for (const item of items) {
    const isSeparator = item.type === 'separator';
    const last = result[result.length - 1];
    if (isSeparator && (!last || last.type === 'separator')) continue;
    result.push(item);
  }
  while (result[result.length - 1]?.type === 'separator') result.pop();
  return result;
}

function fileItems(options: AppMenuOptions): MenuItemConstructorOptions[] {
  return [
    {
      label: 'Quick capture…',
      // Works while Notesploy is in front, also when the shortcut for every app is off or taken.
      accelerator: 'CmdOrCtrl+N',
      click: () => options.onQuickCapture(),
    },
    {
      label: 'Offline copy…',
      accelerator: 'CmdOrCtrl+Shift+O',
      click: () => options.onOfflineCopy(),
    },
    { type: 'separator' },
    // macOS keeps Settings in the app menu, which Windows and Linux do not have.
    ...(options.platform === 'darwin'
      ? []
      : [
          {
            label: 'Settings…',
            accelerator: 'CmdOrCtrl+,',
            click: () => options.onOpenSettings(),
          },
          { type: 'separator' as const },
        ]),
    { role: 'close' },
    {
      label: 'Print…',
      accelerator: 'CmdOrCtrl+P',
      click: () => options.onPrint(),
    },
    // macOS has it in the app menu. On Windows, Ctrl+Q is too close to Ctrl+W and not expected.
    ...(options.platform === 'linux'
      ? [
          { type: 'separator' as const },
          {
            role: 'quit' as const,
            label: 'Quit Notesploy',
            accelerator: 'Ctrl+Q',
          },
        ]
      : []),
  ];
}

// Another key for something in the same menu. An item has room for one accelerator.
const hiddenKey = (
  accelerator: string,
  click: () => void,
): MenuItemConstructorOptions => ({
  // Nobody sees it, but without one Electron refuses the whole menu, and the app does not start.
  label: accelerator,
  accelerator,
  click,
  visible: false,
  acceleratorWorksWhenHidden: true,
});

function viewItems(options: AppMenuOptions): MenuItemConstructorOptions[] {
  const isMac = options.platform === 'darwin';
  const zoomIn = () => options.onZoom('in');
  const zoomOut = () => options.onZoom('out');
  const resetZoom = () => options.onZoom('reset');
  return [
    {
      label: 'Back',
      // Option+Left moves the text cursor on macOS, so the keys differ there.
      accelerator: isMac ? 'Cmd+[' : 'Alt+Left',
      click: () => options.onBack(),
    },
    {
      label: 'Forward',
      accelerator: isMac ? 'Cmd+]' : 'Alt+Right',
      click: () => options.onForward(),
    },
    { type: 'separator' },
    // Not the roles: a page with unsaved text has to save first, and the zoom shows its level.
    {
      label: 'Reload',
      accelerator: 'CmdOrCtrl+R',
      click: () => options.onReload(false),
    },
    {
      label: 'Force reload',
      accelerator: 'CmdOrCtrl+Shift+R',
      click: () => options.onReload(true),
    },
    // The reload keys people know from their browser on Windows and Linux.
    ...(isMac
      ? []
      : [
          hiddenKey('F5', () => options.onReload(false)),
          hiddenKey('CmdOrCtrl+F5', () => options.onReload(true)),
        ]),
    ...(options.isPackaged ? [] : [{ role: 'toggleDevTools' as const }]),
    { type: 'separator' },
    {
      label: 'Find in page…',
      accelerator: 'CmdOrCtrl+F',
      click: () => options.onFind(),
    },
    {
      label: 'Find next',
      accelerator: 'CmdOrCtrl+G',
      click: () => options.onFindNext(),
    },
    {
      label: 'Find previous',
      accelerator: 'CmdOrCtrl+Shift+G',
      click: () => options.onFindPrevious(),
    },
    hiddenKey('F3', () => options.onFindNext()),
    hiddenKey('Shift+F3', () => options.onFindPrevious()),
    { type: 'separator' },
    { label: 'Actual size', accelerator: 'CmdOrCtrl+0', click: resetZoom },
    { label: 'Zoom in', accelerator: 'CmdOrCtrl+=', click: zoomIn },
    { label: 'Zoom out', accelerator: 'CmdOrCtrl+-', click: zoomOut },
    // '+' typed with Shift, and the number pad.
    hiddenKey('CmdOrCtrl+Plus', zoomIn),
    hiddenKey('CmdOrCtrl+numadd', zoomIn),
    hiddenKey('CmdOrCtrl+numsub', zoomOut),
    hiddenKey('CmdOrCtrl+num0', resetZoom),
    { type: 'separator' },
    { role: 'togglefullscreen' },
  ];
}

// Builds the application menu. On macOS it carries the standard app, edit and window
// menus so Cmd+C/V/X/A/Z, Cmd+Q, Cmd+W, Cmd+H and Cmd+M keep working. Windows and Linux
// hide the menu bar, but the same items still drive their accelerators.
export function buildAppMenuTemplate(
  options: AppMenuOptions,
): MenuItemConstructorOptions[] {
  const file: MenuItemConstructorOptions = {
    label: 'File',
    submenu: fileItems(options),
  };
  const edit: MenuItemConstructorOptions = { role: 'editMenu' };
  const view: MenuItemConstructorOptions = {
    label: 'View',
    submenu: viewItems(options),
  };

  if (options.platform !== 'darwin') {
    return [file, edit, view];
  }

  const appSubmenu: MenuItemConstructorOptions[] = [
    { role: 'about' },
    ...(options.onCheckForUpdates
      ? [
          {
            label: 'Check for updates…',
            click: () => options.onCheckForUpdates?.(),
          } satisfies MenuItemConstructorOptions,
        ]
      : []),
    { type: 'separator' },
    {
      label: 'Settings…',
      accelerator: 'Cmd+,',
      click: () => options.onOpenSettings(),
    },
    { type: 'separator' },
    { role: 'hide' },
    { role: 'hideOthers' },
    { role: 'unhide' },
    { type: 'separator' },
    { role: 'quit' },
  ];

  return [
    { label: options.appName, submenu: appSubmenu },
    file,
    edit,
    view,
    { role: 'windowMenu' },
    {
      label: 'Help',
      submenu: [
        {
          label: 'Notesploy help',
          click: () => options.onOpenLink(HELP_URL),
        },
        {
          label: 'Keyboard shortcuts',
          click: () => options.onKeyboardShortcuts(),
        },
        {
          label: 'Send feedback…',
          click: () => options.onSendFeedback(),
        },
      ],
    },
  ];
}

function spellingItems(
  params: ContextMenuParams,
  options: ContextMenuOptions,
): MenuItemConstructorOptions[] {
  const word = params.misspelledWord;
  if (!params.isEditable || !word) return [];
  const suggestions = params.dictionarySuggestions ?? [];
  return [
    ...suggestions.map(
      (suggestion): MenuItemConstructorOptions => ({
        label: suggestion,
        click: () => options.onReplaceMisspelling(suggestion),
      }),
    ),
    ...(suggestions.length === 0
      ? [{ label: 'No suggestions', enabled: false }]
      : []),
    {
      label: 'Add to dictionary',
      click: () => options.onAddToDictionary(word),
    },
    { type: 'separator' },
  ];
}

function editItems(
  params: ContextMenuParams,
  options: ContextMenuOptions,
): MenuItemConstructorOptions[] {
  const flags = params.editFlags;
  if (params.isEditable) {
    // The find bar and some fields of the web app are not checked at all.
    const languages =
      params.spellcheckEnabled === false ? [] : options.spellingLanguages();
    return [
      { role: 'undo', enabled: flags.canUndo },
      { role: 'redo', enabled: flags.canRedo },
      { type: 'separator' },
      { role: 'cut', enabled: flags.canCut },
      { role: 'copy', enabled: flags.canCopy },
      { role: 'paste', enabled: flags.canPaste },
      {
        role: 'pasteAndMatchStyle',
        label: 'Paste as plain text',
        enabled: flags.canPaste,
      },
      { role: 'selectAll', enabled: flags.canSelectAll },
      ...(languages.length > 0
        ? [
            { type: 'separator' as const },
            { label: 'Spelling', submenu: languages },
          ]
        : []),
    ];
  }
  // Read-only content only offers the items that can act on the current page.
  return [
    ...(flags.canCopy ? [{ role: 'copy' as const }] : []),
    ...(flags.canSelectAll ? [{ role: 'selectAll' as const }] : []),
  ];
}

// Only web and mail links are offered for "Open link in browser"; other schemes would do nothing.
const OPENABLE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

export function isOpenableLink(url: string): boolean {
  const parsed = URL.parse(url);
  return parsed !== null && OPENABLE_PROTOCOLS.has(parsed.protocol);
}

function linkItems(
  params: ContextMenuParams,
  options: ContextMenuOptions,
): MenuItemConstructorOptions[] {
  const url = params.linkURL;
  if (!url) return [];
  const openItems = options.isOwnLink(url)
    ? [
        { label: 'Open link', click: () => options.onOpenOwnLink(url) },
        {
          label: 'Open link in new window',
          click: () => options.onOpenInNewWindow(url),
        },
      ]
    : isOpenableLink(url)
      ? [
          {
            label: 'Open link in browser',
            click: () => options.onOpenLink(url),
          },
        ]
      : [];
  return [
    ...openItems,
    { label: 'Copy link address', click: () => options.onCopyLink(url) },
  ];
}

// Builds the right-click menu for the page from Electron's context-menu params.
// Returns an empty list when no item applies.
export function buildContextMenuTemplate(
  params: ContextMenuParams,
  options: ContextMenuOptions,
): MenuItemConstructorOptions[] {
  const imageItems: MenuItemConstructorOptions[] =
    params.mediaType === 'image'
      ? [
          {
            label: 'Copy image',
            click: () => options.onCopyImage(params.x, params.y),
          },
        ]
      : [];
  const inspectItems: MenuItemConstructorOptions[] = options.isPackaged
    ? []
    : [
        {
          label: 'Inspect element',
          click: () => options.onInspect(params.x, params.y),
        },
      ];

  return tidy([
    ...spellingItems(params, options),
    ...editItems(params, options),
    { type: 'separator' },
    ...linkItems(params, options),
    { type: 'separator' },
    ...imageItems,
    { type: 'separator' },
    ...inspectItems,
  ]);
}
