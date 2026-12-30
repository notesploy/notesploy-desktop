import {
  app,
  autoUpdater,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  Notification,
  powerMonitor,
  safeStorage,
  screen,
  session,
  shell,
  Tray,
  WebContentsView,
  type BrowserWindowConstructorOptions,
  type MenuItemConstructorOptions,
  type Session,
  type WebContents,
  type WebPreferences,
} from 'electron';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import dns from 'node:dns';
import fs from 'node:fs';
import path from 'node:path';
import started from 'electron-squirrel-startup';
import { updateElectronApp, UpdateSourceType } from 'update-electron-app';
import { inAppPath } from './app-links';
import { createAttentionNotice } from './attention-notice';
import { createBackgroundLifecycle, showWindow } from './background';
import { attachDownloadHandler } from './downloads';
import {
  findDeepLinkInArgv,
  parseDeepLink,
  registerProtocol,
  setupSingleInstance,
  type DeepLink,
} from './deep-link';
import {
  SETTINGS_CHANGED_CHANNEL,
  type DesktopSettingChange,
  type DesktopSettingsReply,
} from './desktop-settings';
import {
  CANCEL_BROWSER_SIGN_IN_CHANNEL,
  createBrowserSignInIpc,
  SIGN_IN_PROGRESS_CHANNEL,
  START_BROWSER_SIGN_IN_CHANNEL,
} from './browser-sign-in-ipc';
import { createBrowserSignIn, SESSION_COOKIE_NAME } from './browser-sign-in';
import { CAPTURE_MIN } from './capture-bounds';
import { readClipboard } from './capture-clipboard';
import {
  CAPTURE_CHANNEL,
  CAPTURE_FINISH_CHANNEL,
  CAPTURE_TYPED_CHANNEL,
} from './capture-page';
import { createCaptureWindow } from './capture-window';
import { fetchPublicSource, SOURCE_USER_AGENT } from './fetch-source';
import { createFetchSourceHandler } from './fetch-source-ipc';
import { createFindBar, type FindBar } from './find-bar';
import { watchForFrozenPage, type FrozenPage } from './frozen-page';
import { createLastPage, isWorkspacePath } from './last-page';
import { LEAVE_AGAIN_CHANNEL } from './leave-again';
import { createActiveNotifications } from './notifications';
import { attachLoadRecovery, type LoadRecovery } from './load-recovery';
import {
  createLoginItem,
  createLoginItemOffer,
  HIDDEN_FLAG,
  removeLoginItemOnUninstall,
  startsHidden,
} from './login-item';
import {
  buildAppMenuTemplate,
  buildContextMenuTemplate,
  FEEDBACK_EMAIL_URL,
} from './menus';
import { createOfflineDialogs } from './offline-dialogs';
import { createOfflineMode, type OfflineStatus } from './offline/offline-mode';
import { keepOpenNotes, parseOpenNotes } from './offline/open-notes';
import { requestPage } from './offline/page-request';
import { encodeActionData } from './offline/router-data';
import {
  deleteSealedFolder,
  openSealedFolder,
  type KeyVault,
} from './offline/sealed-folder';
import { createOpeningScreen, type OpeningScreen } from './opening-screen';
import {
  CONNECTION_LOST_CHANNEL,
  KEEP_OPEN_NOTES_CHANNEL,
  NETWORK_CHANNEL,
  NOTE_SAVED_CHANNEL,
  NOTIFICATION_CHANNEL,
  OFFLINE_STATUS_CHANNEL,
  parseNotification,
  parseSavedNote,
  REFRESH_PAGE_CHANNEL,
  REVIEW_CHANGES_CHANNEL,
  SAVE_REFUSED_CHANNEL,
  SIGN_OUT_CHANNEL,
  STORED_NOTE_CHANNEL,
} from './page-bridge';
import {
  IS_WEB_APP,
  navigateScript,
  NOTHING_TYPED,
  PAGE_STAYS,
  refreshAfterEditingScript,
  refreshScript,
  runInPage,
  saveInPage,
} from './page-scripts';
import { SHARE_PATH, sharedText } from './quick-capture';
import {
  createRefreshOthers,
  isSamePage,
  MAX_READING_WINDOWS,
  placeBeside,
  READING_MIN_HEIGHT,
  READING_MIN_WIDTH,
} from './reading-windows';
import { createSafeQuit } from './safe-quit';
import {
  createReviewWindow,
  REVIEW_MIN_SIZE,
  reviewBounds,
} from './review-window';
import {
  guardFrameNavigation,
  isAllowedConsentRedirect,
  isAllowedOrigin,
  isSafeExternalUrl,
} from './security';
import { createSignInRetryTarget } from './retry-target';
import { answerSettings, createSettingsService } from './settings-service';
import { shortcutLines } from './shortcut-list';
import { spellingLanguageItems } from './spelling';
import {
  createShortcutSetting,
  SHORTCUT_OFF,
  shortcutLabel,
  type ShortcutSetting,
} from './shortcut-setting';
import { createShortcutWindow, SHORTCUT_WINDOW_SIZE } from './shortcut-window';
import {
  createTray,
  setTrayMenu,
  trayHint,
  trayIconPath,
  trayTooltip,
  type TrayLike,
  type TrayMenuOptions,
} from './tray';
import { lookForTray } from './tray-support';
import {
  closeEvenIfHung,
  createUnsavedGuard,
  type UnsavedGuard,
} from './unsaved-guard';
import { createUpdateNotice, RELEASES_URL } from './update-notice';
import { startAutoUpdates } from './updater';
import { createUpdates } from './updates';
import {
  applyMaximized,
  createWindowStateKeeper,
  loadWindowState,
  minimumSize,
  windowBoundsOptions,
  type Rect,
} from './window-state';
import { createZoom, parseZoomStep, ZOOM_CHANNEL, type ZoomStep } from './zoom';

const WINDOW_STATE_FILE = 'window-state.json';
const TRAY_HINT_FILE = 'tray-hint';
const LAST_PAGE_FILE = 'last-page';
const THEME_FILE = 'theme';
const ZOOM_FILE = 'zoom';
const NO_OFFLINE_COPY_FILE = 'no-offline-copy';
const SHORTCUT_FILE = 'quick-capture-shortcut';
const CAPTURE_SIZE_FILE = 'quick-capture-size';
// The keys the user has been told about, because another app has them.
const SHORTCUT_TAKEN_FILE = 'shortcut-taken';
const ANNOUNCED_VERSION_FILE = 'announced-version';
const QUIT_ON_CLOSE_FILE = 'quit-on-close';
// How many quick captures were saved, until the app has offered to open at sign-in.
const CAPTURES_SAVED_FILE = 'captures-saved';
const RELEASES_TIMEOUT_MS = 20_000;
// How long a Linux desktop may take to say whether it has a tray.
const TRAY_ANSWER_TIMEOUT_MS = 3_000;
// How long a window may stay hidden while its first page loads.
const SHOW_WINDOW_AFTER_MS = 400;
// A page nobody has looked at for this long may be loaded again.
const PAGE_UNUSED_AFTER_MS = 5 * 60_000;
// What somebody who uses the page does with a mouse or a finger. Moving over it is not enough.
const USES_PAGE = new Set([
  'mouseDown',
  'mouseWheel',
  'touchStart',
  'gestureScrollBegin',
]);
// How long the app waits at the start for the copy on this computer.
const OPEN_COPY_WITHIN_MS = 2_000;
// The web app's own page colours, so a window that is still empty already looks like it.
const PAGE_COLORS = { light: '#fbfaff', dark: '#141019' };
// Squirrel.Windows default app user model id for name "Notesploy" and exe "Notesploy.exe".
const WINDOWS_APP_USER_MODEL_ID = 'com.squirrel.Notesploy.Notesploy';

// A window with Notesploy's own pages: the main one, or a reading window beside it.
interface AppWindow {
  readonly window: BrowserWindow;
  readonly contents: WebContents;
  readonly isMain: boolean;
  readonly guard: UnsavedGuard;
  readonly findBar: FindBar;
  // Loads a page from the start. A link inside the page does not (openIn).
  load(url: string): void;
  // The page to go back to when the one on screen is not Notesploy's.
  retryUrl(): string;
  // Notesploy can be reached again.
  connectionBack(): void;
  readonly frozenPage: FrozenPage;
  // As its page last reported it.
  theme?: 'dark' | 'light';
}

if (started) {
  // Handle creating/removing shortcuts on Windows when installing/uninstalling.
  removeLoginItemOnUninstall(process.argv, app, WINDOWS_APP_USER_MODEL_ID);
  app.quit();
} else {
  app.enableSandbox();
  runDesktopApp();
}

function runDesktopApp() {
  // Latest notesploy-desktop:// link that arrived before a window existed.
  let pendingLink: DeepLink | null = null;
  // Only one copy runs. A second launch hands its link (or just its focus) to this copy.
  const hasLock = setupSingleInstance({
    app,
    onSecondInstance: (argv) => {
      const link = findDeepLinkInArgv(argv);
      if (link) openDeepLink(link);
      // The computer started it, not the user.
      else if (argv.includes(HIDDEN_FLAG)) return;
      // It may be gone although the app runs. Before the first one, there is one on its way.
      else if (mainWindowRef) openMainWindow();
    },
    onOpenUrl: (url) => openDeepLink(parseDeepLink(url)),
  });
  if (!hasLock) {
    app.quit();
    return;
  }
  registerProtocol({
    app,
    isPackaged: app.isPackaged,
    execPath: process.execPath,
    argv: process.argv,
  });
  pendingLink = findDeepLinkInArgv(process.argv);

  const appUrl = new URL(
    (!app.isPackaged && process.env.NOTESPLOY_APP_URL) ||
      'https://app.notesploy.com',
  );
  if (!isAllowedOrigin(appUrl.href, appUrl.origin)) {
    throw new Error('NOTESPLOY_APP_URL must use HTTP or HTTPS.');
  }

  const allowedPermissions = new Set([
    'clipboard-sanitized-write',
    'notifications',
    'fullscreen',
  ]);

  function isAllowedPermission(permission: string, requestingUrl: string) {
    return (
      allowedPermissions.has(permission) &&
      isAllowedOrigin(requestingUrl, appUrl.origin)
    );
  }

  // Links leave the app only in the default browser or mail client. Consent redirects from the
  // OAuth consent page may also go to a loopback address or an app scheme (see security.ts).
  function openExternal(
    url: string,
    allowed: (candidate: string) => boolean = isSafeExternalUrl,
  ) {
    if (allowed(url)) {
      void shell.openExternal(new URL(url).href).catch((error: Error) => {
        console.error('Failed to open external URL:', error.message);
      });
    }
  }

  function focusedPage() {
    return BrowserWindow.getFocusedWindow()?.webContents;
  }

  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault());

    const guardNavigation = (event: {
      url: string;
      preventDefault(): void;
    }) => {
      if (isAllowedOrigin(event.url, appUrl.origin)) return;
      event.preventDefault();
      // After Allow or Cancel, the consent page sends the browser to the client's redirect URI.
      const current = URL.parse(contents.getURL());
      const onConsent =
        current !== null &&
        isAllowedOrigin(current.href, appUrl.origin) &&
        current.pathname === '/oauth/consent';
      openExternal(
        event.url,
        onConsent ? isAllowedConsentRedirect : isSafeExternalUrl,
      );
    };

    contents.on('will-navigate', guardNavigation);
    contents.on('will-redirect', guardNavigation);
    contents.on('will-frame-navigate', (event) => {
      guardFrameNavigation(event, appUrl.origin);
    });

    contents.setWindowOpenHandler(({ url }) => {
      const target = ownTarget(url);
      if (target === undefined) openExternal(url);
      else openInNewWindow(target, contents);
      return { action: 'deny' };
    });

    contents.on('context-menu', (_event, params) => {
      const template = buildContextMenuTemplate(params, {
        isPackaged: app.isPackaged,
        isOwnLink: (url) => ownTarget(url) !== undefined,
        onOpenOwnLink: (url) => {
          const target = ownTarget(url) ?? appUrl.href;
          const own = appWindowOf(contents);
          if (own) openIn(own, target);
          else openInApp(target);
        },
        onOpenInNewWindow: (url) =>
          openInNewWindow(ownTarget(url) ?? appUrl.href, contents),
        spellingLanguages: () =>
          spellingLanguageItems(
            process.platform,
            contents.session,
            app.getPreferredSystemLanguages(),
          ),
        onOpenLink: (url) => openExternal(url),
        onCopyLink: (url) => clipboard.writeText(url),
        onInspect: (x, y) => contents.inspectElement(x, y),
        onCopyImage: (x, y) => contents.copyImageAt(x, y),
        onReplaceMisspelling: (suggestion) =>
          contents.replaceMisspelling(suggestion),
        onAddToDictionary: (word) =>
          contents.session.addWordToSpellCheckerDictionary(word),
      });
      if (template.length === 0) return;
      Menu.buildFromTemplate(template).popup({
        window: BrowserWindow.fromWebContents(contents) ?? undefined,
      });
    });
  });

  // Where a link to one of Notesploy's own pages leads, or undefined for one that belongs in the
  // browser.
  function ownTarget(url: string): string | undefined {
    const ownPath = inAppPath(url, appUrl.origin);
    return ownPath && new URL(ownPath, appUrl.origin).href;
  }

  // Every window that is open now, in the order they were opened.
  const appWindows: AppWindow[] = [];
  const readingWindows = () => appWindows.filter(({ isMain }) => !isMain);

  function appWindowOf(contents: WebContents): AppWindow | undefined {
    return appWindows.find((one) => one.contents === contents);
  }

  function focusedAppWindow(): AppWindow | undefined {
    const focused = BrowserWindow.getFocusedWindow();
    return appWindows.find(({ window }) => window === focused);
  }

  app.on('browser-window-created', (_event, window) => {
    closeEvenIfHung({ window, page: window.webContents }, (callback, ms) =>
      setTimeout(callback, ms),
    );
    // Windows only: it is about to shut down or to log off.
    window.on('query-session-end', (event) => {
      if (safeQuit.sessionEnding(event.reasons)) event.preventDefault();
    });
  });

  // The page draws under a hidden title bar; Windows/Linux keep native caption buttons as an overlay.
  const isMac = process.platform === 'darwin';
  const iconsDirectory = app.isPackaged
    ? path.join(process.resourcesPath, 'icons')
    : path.join(app.getAppPath(), 'assets', 'icons');
  const iconExtension = process.platform === 'win32' ? 'ico' : 'png';

  // The page's own theme, as it last reported it. It can differ from the system's.
  let pageTheme: 'dark' | 'light' | undefined;
  function isDark(): boolean {
    if (pageTheme === undefined) {
      const saved = readUserFile(THEME_FILE);
      if (saved === 'dark' || saved === 'light') pageTheme = saved;
    }
    return pageTheme === undefined
      ? nativeTheme.shouldUseDarkColors
      : pageTheme === 'dark';
  }

  function getAppIcon() {
    const iconName = nativeTheme.shouldUseDarkColors
      ? 'notesploy-dark'
      : 'notesploy';
    return path.join(iconsDirectory, `${iconName}.${iconExtension}`);
  }

  const titleBarHeight = 40;
  const overlayFor = (dark: boolean) => ({
    color: '#00000000',
    symbolColor: dark ? '#f4f4f5' : '#18181b',
    height: titleBarHeight,
  });

  // The preload reports the page's theme so the caption buttons stay legible.
  ipcMain.on('notesploy:theme', (event, theme: unknown) => {
    if (theme !== 'dark' && theme !== 'light') return;
    if (!isFromApp(event)) return;
    if (theme !== pageTheme) {
      pageTheme = theme;
      writeUserFile(THEME_FILE, theme);
      captureWindow.refreshTheme();
      reviewWindow.refreshTheme();
    }
    const own = appWindowOf(event.sender);
    if (own) {
      own.theme = theme;
      own.findBar.refreshTheme();
    }
    const window = BrowserWindow.fromWebContents(event.sender);
    window?.setBackgroundColor(PAGE_COLORS[theme]);
    if (!isMac) window?.setTitleBarOverlay(overlayFor(theme === 'dark'));
  });

  // Dedicated, in-memory session for client-side source fetches: no persisted cookies or storage.
  let sourceFetchSession: Session | undefined;
  function getSourceFetchSession(): Session {
    if (!sourceFetchSession) {
      sourceFetchSession = session.fromPartition('notesploy-source-fetch');
      sourceFetchSession.setUserAgent(SOURCE_USER_AGENT);
      sourceFetchSession.setPermissionRequestHandler(
        (_contents, _p, callback) => callback(false),
      );
    }
    return sourceFetchSession;
  }

  // The web app asks for a page or PDF that the server could not fetch (see fetch-source.ts).
  ipcMain.handle(
    'notesploy:fetch-source',
    createFetchSourceHandler({
      appOrigin: appUrl.origin,
      run: (url, kind) => {
        const fetchSession = getSourceFetchSession();
        return fetchPublicSource(url, kind, {
          fetch: (target, init) => fetchSession.fetch(target, init),
          lookup: (hostname) => dns.promises.lookup(hostname, { all: true }),
        });
      },
    }),
  );

  // Set while a sign-in that did not finish has left the retry page as the current navigation.
  const signInRetry = createSignInRetryTarget();

  // Google and Apple sign-in in the system browser (browser-sign-in.ts). The sign-in page is opened
  // from a URL built here alone, so it does not go through isSafeExternalUrl.
  const browserSignIn = createBrowserSignIn({
    appOrigin: appUrl.origin,
    randomBytes: (size) => randomBytes(size),
    sha256: (data) => createHash('sha256').update(data).digest(),
    now: () => Date.now(),
    openExternal: (url) => shell.openExternal(url),
    fetch: (url, init) => fetch(url, init),
    setSessionCookie: async (cookie) => {
      await session.defaultSession.cookies.set(cookie);
      // Written now, so a crash soon after cannot undo the sign-in.
      await session.defaultSession.cookies.flushStore();
    },
    loadApp: (url) => {
      const isRetry = new URL(url).pathname === '/login';
      // Every window with the sign-in page waits for this answer, whichever it was started from.
      const waiting = readingWindows().filter(({ contents }) =>
        isSignInPage(contents),
      );
      for (const own of waiting) own.load(isRetry ? url : own.retryUrl());
      const isMainWaiting = isSignInPage(appPage());
      if (isRetry && captureWindow.retryBrowserSignIn(url)) {
        if (isMainWaiting) mainLoad?.(url);
        return;
      }
      // It is not the main window's failure, so that keeps its page.
      if (isRetry && waiting.length > 0 && !isMainWaiting) return;
      signInRetry.remember(url);
      const goesOnInCapture = !isRetry && captureWindow.browserSignedIn();
      if (goesOnInCapture && mainWindowRef?.isDestroyed() === false) {
        // Behind the quick capture window, not in front of it.
        mainLoad?.(url);
      } else {
        loadInApp(url);
      }
    },
    onAccepted: () => {
      // Quick capture can show the sign-in page, too.
      for (const { webContents } of BrowserWindow.getAllWindows()) {
        if (isAllowedOrigin(webContents.getURL(), appUrl.origin)) {
          webContents.send(SIGN_IN_PROGRESS_CHANNEL);
        }
      }
    },
    isSignInPage: () => appPages().some(isSignInPage),
    log: (message) => {
      if (!app.isPackaged) console.info(message);
    },
  });
  const browserSignInIpc = createBrowserSignInIpc({
    appOrigin: appUrl.origin,
    start: (provider) => browserSignIn.start(provider),
    cancel: () => browserSignIn.cancel(),
  });
  ipcMain.handle(START_BROWSER_SIGN_IN_CHANNEL, (event, provider) => {
    if (isFromApp(event)) captureWindow.browserSignInStarted(event.sender);
    return browserSignInIpc.start(event, provider);
  });
  ipcMain.on(CANCEL_BROWSER_SIGN_IN_CHANNEL, (event) =>
    browserSignInIpc.cancel(event),
  );

  // Set once the tray icon can be seen. Without one, Windows and Linux quit on close (see
  // background.ts).
  let trayReady = false;
  let quitOnClose = fs.existsSync(userDataFile(QUIT_ON_CLOSE_FILE));

  // Closing the window hides it; only Quit (or the OS shutting down) ends the app.
  const lifecycle = createBackgroundLifecycle({
    platform: process.platform,
    app,
    hasTray: () => trayReady,
    keepRunning: () => !quitOnClose,
    hasOtherWindows: () => readingWindows().length > 0,
    onFirstHide: showTrayHint,
    hasShownHint: () => fs.existsSync(userDataFile(TRAY_HINT_FILE)),
    setShownHint: () => writeUserFile(TRAY_HINT_FILE, ''),
  });

  // One for each window whose page can hold text (askBeforeLeaving).
  const guards = new Map<BrowserWindow, UnsavedGuard>();
  // However the app quits, its pages save first (safe-quit.ts).
  const safeQuit = createSafeQuit({
    guards: () => [...guards.values(), ...captureWindow.quitGuards()],
    hasWindows: () => BrowserWindow.getAllWindows().length > 0,
    quit: () => app.quit(),
    closeWindows: () => {
      for (const window of BrowserWindow.getAllWindows()) window.close();
    },
    markQuitting: lifecycle.markQuitting,
    cancelQuit: lifecycle.cancelQuit,
    isQuitting: lifecycle.isQuitting,
  });
  app.on('before-quit', (event) => safeQuit.beforeQuit(event));
  // Electron does not emit before-quit when quitAndInstall() closes the windows on macOS; the
  // updater's own event marks the quit so the windows are allowed to close. On Windows it quits the
  // app like anything else. Windows session-end is handled per window.
  lifecycle.attachUpdater(autoUpdater);
  if (isMac) {
    autoUpdater.on('before-quit-for-update', () => safeQuit.beforeUpdate());
  }

  const windowStateKeeper = createWindowStateKeeper({
    writeFile: (contents) =>
      fs.writeFileSync(userDataFile(WINDOW_STATE_FILE), contents),
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
  });

  function userDataFile(name: string): string {
    return path.join(app.getPath('userData'), name);
  }

  function readUserFile(name: string): string | undefined {
    try {
      return fs.readFileSync(userDataFile(name), 'utf8');
    } catch {
      return undefined;
    }
  }

  // For small conveniences only: the app works the same when one of them is not stored.
  function writeUserFile(name: string, contents: string): void {
    try {
      fs.writeFileSync(userDataFile(name), contents);
    } catch {
      // Best effort.
    }
  }

  // True for a message from the top frame of one of Notesploy's own pages.
  function isFromApp(event: {
    senderFrame: { url: string; parent: unknown } | null;
  }): boolean {
    return (
      event.senderFrame !== null &&
      event.senderFrame.parent === null &&
      isAllowedOrigin(event.senderFrame.url, appUrl.origin)
    );
  }

  const lastPage = createLastPage({
    read: () => fs.readFileSync(userDataFile(LAST_PAGE_FILE), 'utf8'),
    write: (text) => fs.writeFileSync(userDataFile(LAST_PAGE_FILE), text),
  });

  const zoom = createZoom({
    read: () => fs.readFileSync(userDataFile(ZOOM_FILE), 'utf8'),
    write: (text) => writeUserFile(ZOOM_FILE, text),
  });

  // Every change of the zoom goes through here: wheel, keys, menu, find bar and the bubble itself.
  function changeZoom(contents: WebContents, step: ZoomStep): void {
    zoom.step(contents, step, appWindowOf(contents)?.findBar.isOpen());
  }

  // For every window that shows pages to read or to write in.
  function followZoom(contents: WebContents): void {
    contents.on('zoom-changed', (_event, direction) =>
      changeZoom(contents, direction),
    );
    contents.on('did-navigate', () => zoom.pageShown(contents));
  }

  ipcMain.on(ZOOM_CHANNEL, (event, value: unknown) => {
    const step = parseZoomStep(value);
    // Also from the shell's own pages. No other page can be in one of our windows.
    const isOwn =
      event.senderFrame?.parent === null &&
      BrowserWindow.fromWebContents(event.sender) !== null;
    if (step && isOwn) changeZoom(event.sender, step);
  });

  // The key that protects the offline copy is kept by the operating system.
  const vault: KeyVault = {
    async isAvailable() {
      // Without a keyring, Electron on Linux only hides the text with a fixed password.
      if (
        process.platform === 'linux' &&
        safeStorage.getSelectedStorageBackend() === 'basic_text'
      ) {
        return false;
      }
      return safeStorage.isAsyncEncryptionAvailable();
    },
    seal: (text) => safeStorage.encryptStringAsync(text),
    async open(sealed) {
      const { result, shouldReEncrypt } =
        await safeStorage.decryptStringAsync(sealed);
      return { text: result, reseal: shouldReEncrypt };
    },
  };

  const hashText = (text: string) =>
    createHash('sha256').update(text).digest('hex');

  // The offline copy and the changes waiting to be sent (src/offline). Set once the app is ready.
  let offline: ReturnType<typeof createOfflineMode> | undefined;
  let dialogs: ReturnType<typeof createOfflineDialogs> | undefined;

  function startOfflineMode() {
    const mode = createOfflineMode({
      appOrigin: appUrl.origin,
      cookieName: SESSION_COOKIE_NAME,
      session: session.defaultSession,
      requestPage: (request) =>
        requestPage(request, (options) =>
          net.request({ ...options, session: session.defaultSession }),
        ),
      keepCopy: !fs.existsSync(userDataFile(NO_OFFLINE_COPY_FILE)),
      openCopyFolder: () =>
        openSealedFolder({
          dir: userDataFile('offline-copy'),
          vault,
          onLockedKey: 'reset',
        }),
      deleteCopyFolder: () => deleteSealedFolder(userDataFile('offline-copy')),
      openOutboxFolder: () =>
        openSealedFolder({
          dir: userDataFile('unsent-changes'),
          vault,
          onLockedKey: 'keep',
          onSetAside: (dir) =>
            void dialog
              .showMessageBox({
                type: 'warning',
                title: 'Notesploy',
                message:
                  'Some changes you made offline can’t be opened any more',
                detail:
                  'This computer’s key store was reset, and it held the key to them. Notesploy kept the files in case the key comes back.',
                buttons: ['OK', 'Show folder'],
                defaultId: 0,
                cancelId: 0,
                noLink: true,
              })
              .then(({ response }) =>
                response === 1 ? shell.openPath(dir) : undefined,
              ),
        }),
      hash: hashText,
      isNetworkUp: () => net.isOnline(),
      isAppPage: isWorkspacePath,
      isInUse: () =>
        appWindows.some(
          ({ window }) => window.isVisible() && !window.isMinimized(),
        ),
      refreshPages: (after) =>
        refreshAppPages({ keepsLists: after === 'capture' }),
      // The offline page has a timer of its own, but there is no need to wait for it.
      onReachable: () => {
        for (const own of appWindows) own.connectionBack();
      },
      onNoteKept: () => refreshOthers.changed(),
      onFrameOutdated: async () => {
        // Only a page nobody has used yet, or not for a while, is loaded again. It looks the same
        // but for the news.
        const contents = appPage();
        if (!contents) return false;
        const isAway =
          leftAt !== undefined && Date.now() - leftAt >= PAGE_UNUSED_AFTER_MS;
        const isFree =
          !pageUsed ||
          (isAway && (await runInPage(contents.mainFrame, NOTHING_TYPED)));
        if (!isFree || appPage() !== contents) return false;
        if (!mode.reopenFromCopy()) return false;
        mainLoad?.(contents.getURL());
        return true;
      },
      onRefused: () => {
        void dialogs?.needsConnection();
        // The one somebody has just clicked in.
        const contents = pageOf(focusedAppWindow()) ?? appPage();
        if (contents) void runInPage(contents.mainFrame, PAGE_STAYS);
      },
      onStatus: showOfflineStatus,
      onSynced: () => settings.changed(),
      onSignedOut: () => {
        lastPage.clear();
        closeReadingWindows();
        // Its texts belong to the account that is gone.
        reviewWindow.signedOut(mode.status().signInToSend === undefined);
      },
      onSignedIn: () => captureWindow.signedIn(),
      log: (message) => {
        if (!app.isPackaged) console.info(message);
      },
    });
    offline = mode;
    dialogs = createOfflineDialogs({
      offline: {
        ...mode,
        setKeepCopy: async (keep) => {
          rememberKeepCopy(keep);
          await mode.setKeepCopy(keep);
          settings.changed();
        },
      },
      ask: async (box) => {
        const options = {
          type: 'none' as const,
          title: 'Notesploy',
          noLink: true,
          ...box,
        };
        const parent = focusedAppWindow()?.window ?? focusMainWindow();
        const { response } = await (parent
          ? dialog.showMessageBox(parent, options)
          : dialog.showMessageBox(options));
        return response;
      },
      showDeck: (deck) => reviewWindow.open(deck),
      copyText: (text) => clipboard.writeText(text),
      isFocused: () => focusedAppWindow() !== undefined,
      notify: (title, body) =>
        showNotification(title, body, () => openMainWindow()),
      now: () => Date.now(),
    });
    return mode;
  }

  // For the next start.
  function rememberKeepCopy(keep: boolean): void {
    if (keep) fs.rmSync(userDataFile(NO_OFFLINE_COPY_FILE), { force: true });
    else writeUserFile(NO_OFFLINE_COPY_FILE, '');
  }

  // Changes that need a decision have a window of their own (see review-window.ts). It is there
  // without the main window too, for example when a notification has been clicked.
  const reviewWindow = createReviewWindow<BrowserWindow>({
    createWindow: () => {
      const main =
        mainWindowRef && !mainWindowRef.isDestroyed()
          ? mainWindowRef
          : undefined;
      const display = main
        ? screen.getDisplayMatching(main.getBounds())
        : screen.getPrimaryDisplay();
      const window = new BrowserWindow({
        ...reviewBounds(display.workArea),
        ...REVIEW_MIN_SIZE,
        ...windowChrome(),
        webPreferences: {
          ...securePreferences(),
          preload: path.join(__dirname, 'review-preload.cjs'),
          spellcheck: false,
        },
      });
      if (!isMac) window.setMenuBarVisibility(false);
      followZoom(window.webContents);
      // The page's title is the question. The window is named after all of them.
      window.on('page-title-updated', (event) => event.preventDefault());
      return window;
    },
    show: showWindow,
    paint: (window) => {
      window.setBackgroundColor(PAGE_COLORS[isDark() ? 'dark' : 'light']);
      if (!isMac) window.setTitleBarOverlay(overlayFor(isDark()));
    },
    ipcMain,
    copyText: (text) => clipboard.writeText(text),
    isDark,
    now: () => Date.now(),
  });

  const attentionNotice = createAttentionNotice({
    attention: () => offline?.attention() ?? [],
    isFocused: () =>
      focusedAppWindow() !== undefined || reviewWindow.isFocused(),
    notify: (title, body) =>
      showNotification(title, body, () => {
        openMainWindow();
        void dialogs?.review();
      }),
    now: () => Date.now(),
  });

  // The main window's page, when it is one of Notesploy's own.
  function appPage(): WebContents | undefined {
    if (!mainWindowRef || mainWindowRef.isDestroyed()) return undefined;
    const contents = mainWindowRef.webContents;
    return isAllowedOrigin(contents.getURL(), appUrl.origin)
      ? contents
      : undefined;
  }

  // A window's page, when it is one of Notesploy's own.
  function pageOf(own: AppWindow | undefined): WebContents | undefined {
    if (!own || own.window.isDestroyed()) return undefined;
    return isAllowedOrigin(own.contents.getURL(), appUrl.origin)
      ? own.contents
      : undefined;
  }

  // The same for all windows, the main one included.
  function appPages(): WebContents[] {
    return appWindows.flatMap((own) => pageOf(own) ?? []);
  }

  function isSignInPage(contents: WebContents | undefined): boolean {
    return URL.parse(contents?.getURL() ?? '')?.pathname === '/login';
  }

  async function refreshPage(
    contents: WebContents,
    script = refreshScript(),
  ): Promise<void> {
    await runInPage(contents.mainFrame, script);
  }

  async function refreshAppPages(how: { keepsLists: boolean }): Promise<void> {
    const script = refreshScript(how);
    await Promise.all(appPages().map((page) => refreshPage(page, script)));
  }

  // Two windows can show the same note or list.
  const refreshOthers = createRefreshOthers<AppWindow>({
    windows: () => appWindows,
    isFocused: ({ window }) => window.isFocused(),
    refresh: (own) => {
      const contents = pageOf(own);
      if (contents) void refreshPage(contents);
    },
    now: () => Date.now(),
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (timer) => clearTimeout(timer as NodeJS.Timeout),
  });

  function showOfflineStatus(status: OfflineStatus): void {
    _tray?.setToolTip(trayTooltip(status));
    for (const contents of appPages()) {
      contents.send(OFFLINE_STATUS_CHANNEL, status);
    }
    settings.changed();
    captureWindow.refreshConnection();
    if (status.signInToSend) reviewWindow.signedOut(false);
    else reviewWindow.refresh();
    attentionNotice.changed();
  }

  // The page could not reach Notesploy. Answers true when the same request now stays on this computer.
  ipcMain.handle(CONNECTION_LOST_CHANNEL, (event, inDoubt: unknown) =>
    offline && isFromApp(event)
      ? offline.requestFailed(inDoubt === true)
      : false,
  );
  ipcMain.handle(SAVE_REFUSED_CHANNEL, (event) =>
    offline && isFromApp(event) ? offline.takeRefusedSave() : false,
  );
  ipcMain.handle(
    KEEP_OPEN_NOTES_CHANNEL,
    (event, page: unknown, notes: unknown) => {
      // Without the outbox, a save that is refused later would have nowhere to go.
      if (!isFromApp(event) || !offline?.canKeepEdits()) return undefined;
      if (typeof page !== 'string') return undefined;
      const kept = keepOpenNotes(page, parseOpenNotes(notes), hashText);
      if (kept !== undefined && event.senderFrame) {
        void runInPage(event.senderFrame, refreshAfterEditingScript());
      }
      return kept;
    },
  );
  ipcMain.on(NOTE_SAVED_CHANNEL, (event, value: unknown) => {
    const saved = isFromApp(event) ? parseSavedNote(value) : undefined;
    if (!saved) return;
    void offline
      ?.noteSavedByPage(saved.pathname, saved.noteId, saved)
      .catch(() => {});
  });
  ipcMain.on(NETWORK_CHANNEL, (event, up: unknown) => {
    if (isFromApp(event) && typeof up === 'boolean')
      offline?.networkChanged(up);
  });
  ipcMain.handle(STORED_NOTE_CHANNEL, (event, address: unknown) =>
    isFromApp(event) && typeof address === 'string'
      ? offline?.storedNote(address)
      : undefined,
  );
  ipcMain.on(REFRESH_PAGE_CHANNEL, (event) => {
    if (!isFromApp(event) || !event.senderFrame) return;
    void runInPage(event.senderFrame, refreshScript());
  });
  ipcMain.on(REVIEW_CHANGES_CHANNEL, (event) => {
    if (isFromApp(event)) void dialogs?.review();
  });
  ipcMain.handle(SIGN_OUT_CHANNEL, async (event) => {
    if (!isFromApp(event) || !dialogs) return undefined;
    // Staying looks to the web app like a form that has been dealt with.
    return (await dialogs.maySignOut())
      ? undefined
      : encodeActionData({ ok: true });
  });
  ipcMain.on(NOTIFICATION_CHANNEL, (event, value: unknown) => {
    const request = isFromApp(event) ? parseNotification(value) : undefined;
    if (!request) return;
    const { title, body, path: page = '' } = request;
    showNotification(title, body, () => {
      const target = page && ownTarget(new URL(page, appUrl.origin).href);
      if (target) openInApp(target);
      else openMainWindow();
    });
  });
  // The quick capture form. capture-window.ts checks that each message comes from it.
  ipcMain.on(CAPTURE_TYPED_CHANNEL, (event, hasOwnText: unknown) =>
    captureWindow.typed(event, hasOwnText),
  );
  ipcMain.on(CAPTURE_FINISH_CHANNEL, (event, action: unknown) =>
    captureWindow.finish(event, action),
  );
  ipcMain.handle(CAPTURE_CHANNEL, (event, value: unknown) =>
    captureWindow.save(event, value),
  );

  // Active notifications are held so they are not garbage collected before a click. An entry is
  // released when the notification closes, is clicked or fails (on Windows 'close' may not fire),
  // and the set is capped so a burst of notifications cannot grow it without limit.
  const activeNotifications = createActiveNotifications<Notification>();
  function showNotification(
    title: string,
    body: string,
    onClick?: () => void,
    onShown?: () => void,
  ): void {
    if (!Notification.isSupported()) return;
    const notification = new Notification({ title, body });
    activeNotifications.hold(notification, onClick);
    if (onShown) notification.once('show', onShown);
    notification.show();
  }

  function showTrayHint(shown: () => void) {
    const choice = shortcut?.isWorking() ? shortcut.choice() : SHORTCUT_OFF;
    showNotification(
      'Notesploy is still running',
      trayHint(
        process.platform,
        choice === SHORTCUT_OFF ? '' : shortcutLabel(choice, process.platform),
      ),
      () => openMainWindow(),
      shown,
    );
  }

  // Web preferences shared by every Notesploy window: sandboxed, isolated, preload only.
  function securePreferences(): WebPreferences {
    return {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      devTools: !app.isPackaged,
    };
  }

  // Frame and chrome options shared by every Notesploy window. The page draws under a hidden
  // title bar; Windows and Linux keep native caption buttons as an overlay.
  function windowChrome(): BrowserWindowConstructorOptions {
    return {
      show: false,
      // Windows and Linux keep the menu bar hidden; its accelerators still work.
      autoHideMenuBar: !isMac,
      titleBarStyle: 'hidden',
      titleBarOverlay: isMac ? true : overlayFor(isDark()),
      backgroundColor: PAGE_COLORS[isDark() ? 'dark' : 'light'],
      ...(isMac
        ? { trafficLightPosition: { x: 14, y: 13 } }
        : { icon: getAppIcon() }),
      webPreferences: securePreferences(),
    };
  }

  // Loads a page through the recovery wrapper, which arms the stall timer for app pages.
  let mainLoad: ((url: string) => void) | undefined;
  let mainWindowRef: BrowserWindow | undefined;
  // Whether the user has typed, clicked or scrolled in the page since it was loaded.
  let pageUsed = false;
  // Since when the main window has not been the one in use. Undefined while it is.
  let leftAt: number | undefined;

  // Links and text to save open in the quick capture window, which can keep them offline too.
  function isShareLink(link: DeepLink): boolean {
    return link.type === 'open' && link.path.split('?')[0] === SHARE_PATH;
  }

  // Where a deep link leads in the main window, or undefined for links that open nothing there.
  function pendingTargetFor(link: DeepLink): string | undefined {
    return link.type === 'open' && !isShareLink(link)
      ? new URL(link.path, appUrl.origin).href
      : undefined;
  }

  // Where a pending deep link leads, or undefined when none is waiting.
  function pendingTargetUrl(): string | undefined {
    return pendingLink ? pendingTargetFor(pendingLink) : undefined;
  }

  // Shows a new window as soon as there is something to see, or shortly after in any case: an
  // empty window in the right colour says "starting", no window at all says nothing.
  function showWhenReady(window: BrowserWindow): void {
    const show = () => {
      clearTimeout(timer);
      if (!window.isDestroyed() && !window.isVisible()) window.show();
    };
    const timer = setTimeout(show, SHOW_WINDOW_AFTER_MS);
    window.once('ready-to-show', show);
  }

  // What a window shows while its first page has not come yet.
  function openingScreenFor(window: BrowserWindow): OpeningScreen {
    return createOpeningScreen({
      window,
      WebContentsView,
      isDark,
      backgroundColor: () => PAGE_COLORS[isDark() ? 'dark' : 'light'],
      onCreated: (contents) =>
        contents.on('did-navigate', () => zoom.pageShown(contents)),
    });
  }

  function frozenPageFor(window: BrowserWindow): FrozenPage {
    return watchForFrozenPage({
      window,
      ask: async (box) => {
        const { response } = await dialog.showMessageBox(window, {
          type: 'warning',
          title: 'Notesploy',
          noLink: true,
          ...box,
        });
        return response;
      },
      setTimeout: (callback, ms) => setTimeout(callback, ms),
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    });
  }

  // A page may have text that is not saved yet. Electron would silently refuse to leave it. Here it
  // saves first, and the user is asked only when that did not work (unsaved-guard.ts).
  function askBeforeLeaving(
    window: BrowserWindow,
    recovery: LoadRecovery,
  ): UnsavedGuard {
    const contents = window.webContents;
    const guard = createUnsavedGuard({
      window,
      page: contents,
      save: async () => saveInPage(contents.mainFrame),
      ask: async () => {
        // It may be hidden in the tray, and the question is about what it shows.
        showWindow(window);
        const { protocol, pathname } = new URL(contents.getURL());
        const isNewText = protocol === 'data:' || pathname === SHARE_PATH;
        // Not the kind that blocks: until it is answered, the page can still save.
        const { response } = await dialog.showMessageBox(window, {
          type: 'warning',
          title: 'Notesploy',
          message: isNewText
            ? 'This text is not saved yet'
            : 'Your last change could not be saved',
          detail: 'If you leave now, it is lost.',
          buttons: ['Stay', 'Leave anyway'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        return response === 1;
      },
      loading: () => {
        const url = recovery.loading();
        return url === undefined ? undefined : () => recovery.load(url);
      },
      leaveAgain: () => contents.send(LEAVE_AGAIN_CHANNEL),
      quit: safeQuit,
      now: () => Date.now(),
      setTimeout: (callback, ms) => setTimeout(callback, ms),
    });
    guards.set(window, guard);
    window.on('closed', () => guards.delete(window));
    return guard;
  }

  // Loads the page of a window again. In place of the offline page, that is another try.
  function reload(window: BrowserWindow | null, ignoringCache: boolean): void {
    if (!window) return;
    const contents = window.webContents;
    const own = appWindowOf(contents);
    if (own && contents.getURL().startsWith('data:')) {
      own.load(own.retryUrl());
      return;
    }
    const again = () => {
      if (ignoringCache) contents.reloadIgnoringCache();
      else contents.reload();
    };
    const guard = guards.get(window);
    if (guard) guard.leave(again);
    else again();
  }

  // Back and forward skip the offline page, which leaves data: entries in the history.
  function goInHistory(own: AppWindow | undefined, step: -1 | 1): void {
    const history = pageOf(own)?.navigationHistory;
    if (!own || !history) return;
    for (
      let index = history.getActiveIndex() + step;
      index >= 0 && index < history.length();
      index += step
    ) {
      if (!isAllowedOrigin(history.getEntryAtIndex(index).url, appUrl.origin)) {
        continue;
      }
      own.guard.leave(() => history.goToIndex(index));
      return;
    }
  }

  // Where the app opens: a waiting link, the page it was left on, or the Library.
  function startUrl(): string {
    const target = pendingTargetUrl();
    if (target !== undefined) return target;
    const page = lastPage.path();
    if (page !== undefined) return new URL(page, appUrl.origin).href;
    return offline?.canShowPages()
      ? new URL('/library', appUrl.origin).href
      : appUrl.href;
  }

  // Hidden when the computer started the app: the page loads, and the window waits in the tray.
  function createMainWindow(hidden: boolean): BrowserWindow {
    const savedState = loadWindowState({
      readFile: () => fs.readFileSync(userDataFile(WINDOW_STATE_FILE), 'utf8'),
      displays: screen.getAllDisplays(),
      primary: screen.getPrimaryDisplay(),
    });

    const mainWindow = new BrowserWindow({
      title: 'Notesploy',
      ...windowBoundsOptions(savedState),
      ...minimumSize(savedState),
      ...windowChrome(),
    });
    const placeWindow = () => {
      applyMaximized(mainWindow, savedState);
      windowStateKeeper.track(mainWindow);
    };
    // Maximizing a window shows it.
    if (hidden) mainWindow.once('show', placeWindow);
    else placeWindow();
    lifecycle.attach(mainWindow);
    mainWindow.on('page-title-updated', (event) => event.preventDefault());
    return mainWindow;
  }

  // A window to read in, beside the one it was opened from. It closes for real and is not reopened
  // at the next start. Its title is the page's, to tell it from the others in the taskbar.
  function createReadingWindow(opener: BrowserWindow): BrowserWindow {
    return new BrowserWindow({
      title: 'Notesploy',
      ...placeBeside(
        opener.getNormalBounds(),
        appWindows.map(({ window }) => window.getNormalBounds()),
        screen.getDisplayMatching(opener.getBounds()).workArea,
      ),
      minWidth: READING_MIN_WIDTH,
      minHeight: READING_MIN_HEIGHT,
      ...windowChrome(),
    });
  }

  // Everything both kinds of window have: recovery, find, zoom, status, back and forward, and the
  // care for unsaved text. Without an opener it is the main window.
  function createWindow(
    firstUrl: string = startUrl(),
    {
      opener,
      hidden = false,
    }: { opener?: BrowserWindow; hidden?: boolean } = {},
  ): void {
    const isMain = opener === undefined;
    const window = opener
      ? createReadingWindow(opener)
      : createMainWindow(hidden);
    const contents = window.webContents;
    if (!isMac) window.setMenuBarVisibility(false);
    if (!hidden) showWhenReady(window);

    if (!app.isPackaged) {
      contents.once('did-navigate', (_event, url, status) => {
        console.info(
          `Notesploy navigation: HTTP ${status} ${new URL(url).origin}`,
        );
      });
    }

    // Where a reading window is, or is on its way to.
    let page = firstUrl;
    // A try after an outage goes to the pending deep link when there is one.
    const retryUrl = () =>
      isMain ? (signInRetry.current() ?? startUrl()) : page;
    // Attached before the first load so a failed or stalled load shows the offline page.
    const recovery = attachLoadRecovery(contents, {
      appUrl: appUrl.href,
      retryUrl,
      canRecover: () => offline?.canShowPages() ?? false,
      recover: (url) => {
        if (!offline?.canShowPages()) return undefined;
        offline.connectionLost();
        const page = URL.parse(url);
        return page && isWorkspacePath(page.pathname)
          ? url
          : new URL('/library', appUrl.origin).href;
      },
      isWebApp: () => runInPage(contents.mainFrame, IS_WEB_APP),
      isNetworkUp: () => net.isOnline(),
      reach: async () => offline?.reach() ?? 'yes',
      libraryUrl: new URL('/library', appUrl.origin).href,
      opening: openingScreenFor(window),
      isDark,
      now: () => Date.now(),
      setTimeout: (callback, ms) => setTimeout(callback, ms),
    });
    if (isMain) {
      mainLoad = recovery.load;
      mainWindowRef = window;
    }

    const own: AppWindow = {
      window,
      contents,
      isMain,
      load: recovery.load,
      retryUrl,
      connectionBack: recovery.connectionBack,
      frozenPage: frozenPageFor(window),
      guard: askBeforeLeaving(window, recovery),
      findBar: createFindBar({
        window,
        WebContentsView,
        ipcMain,
        preloadPath: path.join(__dirname, 'find-bar-preload.cjs'),
        isDark: () => (own.theme ? own.theme === 'dark' : isDark()),
        onZoom: (step) => changeZoom(contents, step),
        onReload: (ignoringCache) => reload(window, ignoringCache),
        isOffline: () => offline?.status().offline ?? false,
        onSearchAll: (text) =>
          openIn(
            own,
            new URL(`/library?query=${encodeURIComponent(text)}`, appUrl).href,
          ),
        devTools: !app.isPackaged,
      }),
    };
    appWindows.push(own);
    window.on('closed', () => {
      appWindows.splice(appWindows.indexOf(own), 1);
      if (!isMain) lifecycle.otherWindowClosed();
    });

    if (isMain) {
      contents.on('before-input-event', (_event, input) => {
        if (input.type === 'keyDown') pageUsed = true;
      });
      // Fingers as well as the mouse.
      contents.on('input-event', (_event, { type }) => {
        if (USES_PAGE.has(type)) pageUsed = true;
      });
      window.on('focus', () => {
        leftAt = undefined;
      });
      window.on('blur', () => {
        leftAt = Date.now();
      });
    }
    followZoom(contents);
    // The back and forward buttons of a mouse or keyboard, and the swipe on a Mac trackpad.
    window.on('app-command', (event, command) => {
      if (command !== 'browser-backward' && command !== 'browser-forward') {
        return;
      }
      event.preventDefault();
      goInHistory(own, command === 'browser-backward' ? -1 : 1);
    });
    window.on('swipe', (_event, direction) => {
      if (direction === 'left') goInHistory(own, -1);
      if (direction === 'right') goInHistory(own, 1);
    });
    window.on('focus', () => {
      offline?.focused();
      refreshOthers.focused(own);
    });

    // The addresses this window has asked for since the page that it shows now.
    let asked: string[] = [];
    const pathOf = (url: string) => {
      const { pathname, search } = new URL(url);
      return pathname + search;
    };
    contents.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      asked = [pathOf(details.url)];
    });
    contents.on('did-redirect-navigation', (details) => {
      if (details.isMainFrame) asked.push(pathOf(details.url));
    });

    let wasSignInPage = false;
    const pageShown = (url: string) => {
      if (isMain) lastPage.record(url, appUrl.origin);
      if (!isAllowedOrigin(url, appUrl.origin)) return;
      const { pathname } = new URL(url);
      offline?.pageOpened(pathname);
      if (isWorkspacePath(pathname)) {
        page = url;
        // Somebody has signed in here. The other windows need not ask for it again.
        if (wasSignInPage) leaveSignInPages();
      }
      wasSignInPage = pathname === '/login';
    };
    contents.on('did-navigate', (_event, url, status) => {
      if (isMain) pageUsed = false;
      if (status < 400) pageShown(url);
    });
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) pageShown(url);
    });
    contents.on('dom-ready', () => {
      if (!offline || !isAllowedOrigin(contents.getURL(), appUrl.origin)) {
        return;
      }
      contents.send(OFFLINE_STATUS_CHANNEL, offline.status());
      const target = offline.takePendingPath(asked);
      void (async () => {
        // The copy holds the Library as a whole page; any other page opens inside it.
        if (target !== undefined) {
          await runInPage(contents.mainFrame, navigateScript(target));
        }
        offline?.opened(isMain);
      })();
    });

    if (isMain) {
      openPendingLinks(contents);
      offline?.openFromCopy();
    }
    recovery.load(firstUrl);
  }

  // A deep link waits until the Notesploy origin itself has loaded. The offline page also finishes
  // loading, so its finish is ignored and the link stays pending for the retry.
  function openPendingLinks(contents: WebContents): void {
    contents.on('did-finish-load', () => {
      const current = contents.getURL();
      signInRetry.pageLoaded(current, appUrl.origin);
      if (!isAllowedOrigin(current, appUrl.origin)) return;
      const link = pendingLink;
      if (!link) return;
      pendingLink = null;
      // The page is already at the link's target (the offline retry went there): nothing to reload.
      if (link.type === 'open' && pendingTargetFor(link) === current) return;
      openDeepLink(link);
    });
  }

  // Opens a page beside the window that has the link, so that one keeps its place. A link in any
  // other window, such as quick capture, opens in the main one.
  function openInNewWindow(target: string, from: WebContents): void {
    const opener = appWindowOf(from);
    if (!opener) {
      openInApp(target);
      return;
    }
    const open = readingWindows();
    const same = open.find((one) => isSamePage(one.retryUrl(), target));
    if (same) {
      if (same.contents.getURL() === target) showWindow(same.window);
      else openIn(same, target);
    } else if (open.length < MAX_READING_WINDOWS) {
      createWindow(target, { opener: opener.window });
    } else {
      void dialog.showMessageBox(opener.window, {
        type: 'none',
        title: 'Notesploy',
        message: `You already have ${MAX_READING_WINDOWS} extra windows open`,
        detail: 'Close one of them to open another.',
        noLink: true,
      });
    }
  }

  // Nobody is signed in any more, or somebody else. What the windows show is not for them.
  function closeReadingWindows(): void {
    const open = readingWindows();
    const wasUsed = open.some(({ window }) => window.isFocused());
    for (const { window } of open) window.close();
    if (!wasUsed) return;
    // Signed out from there: the main window does not know it yet.
    openMainWindow();
    const contents = appPage();
    if (contents) void refreshPage(contents);
  }

  function leaveSignInPages(): void {
    for (const { contents, load, retryUrl } of appWindows) {
      if (isSignInPage(contents)) load(retryUrl());
    }
  }

  function focusMainWindow(): BrowserWindow | undefined {
    const window =
      mainWindowRef && !mainWindowRef.isDestroyed() ? mainWindowRef : undefined;
    if (window) {
      showWindow(window);
      appWindowOf(window.webContents)?.frozenPage.windowOpened();
    }
    return window;
  }

  // Shows the main window (creating it when needed) and loads a page in it from the start. Needed
  // when the account changes; everything else goes through openInApp.
  function loadInApp(target: string): void {
    if (focusMainWindow()) mainLoad?.(target);
    else createWindow(target);
  }

  // Shows the main window and opens a page in it. Used by deep links, notifications and Settings,
  // which are explicit requests to go to a page.
  function openInApp(target: string): void {
    const main = appWindows.find(({ isMain }) => isMain);
    if (main) openIn(main, target);
    else createWindow(target);
  }

  // Shows a window and opens a page in it, as a link inside the page would.
  function openIn(own: AppWindow, target: string): void {
    showWindow(own.window);
    own.frozenPage.windowOpened();
    const page = pageOf(own);
    const { pathname, search, hash } = new URL(target);
    if (!page || !isWorkspacePath(pathname)) {
      own.load(target);
      return;
    }
    // The frame itself, because the whole page counts as loading until its last picture is there.
    void runInPage(
      page.mainFrame,
      navigateScript(pathname + search + hash, 1_000),
    ).then((opened) => {
      if (!opened && !own.window.isDestroyed()) own.load(target);
    });
  }

  // Shows the main window without replacing what it is doing. The page loads only when the window
  // shows the offline page or nothing at all, so unsaved text is never discarded.
  function openMainWindow(target?: string): void {
    const existing = focusMainWindow();
    if (!existing) {
      createWindow(target);
      return;
    }
    if (!target) return;
    const current = existing.webContents.getURL();
    if (current === '' || current.startsWith('data:')) mainLoad?.(target);
  }

  // The free part of the screen the user is looking at. Wayland does not tell where the pointer is.
  function activeWorkArea(): Rect {
    const knowsPointer = isMac || !process.env.WAYLAND_DISPLAY;
    if (knowsPointer) {
      return screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
        .workArea;
    }
    return mainWindowRef && !mainWindowRef.isDestroyed()
      ? screen.getDisplayMatching(mainWindowRef.getBounds()).workArea
      : screen.getPrimaryDisplay().workArea;
  }

  // Quick capture opens in its own small window, so the page the user is on keeps its unsaved text.
  const captureWindow = createCaptureWindow<BrowserWindow>({
    appOrigin: appUrl.origin,
    isMac,
    readClipboard: () => readClipboard(clipboard),
    canCapture: () => offline?.canCapture() ?? false,
    access: async () => (await offline?.captureAccess()) ?? 'page',
    capture: async (input, isOpen) => {
      if (!offline) throw new Error('Nothing can be stored yet.');
      return offline.capture(input, isOpen);
    },
    connection: () => {
      if (!offline?.status().offline) return 'online';
      return net.isOnline() ? 'unreachable' : 'offline';
    },
    createWindow(bounds, loading) {
      const window = new BrowserWindow({
        title: 'Quick capture',
        ...bounds,
        minWidth: CAPTURE_MIN.width,
        minHeight: CAPTURE_MIN.height,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        ...windowChrome(),
        // A panel takes the keys without bringing the rest of Notesploy forward, so the app the
        // user was in has them again when it closes.
        ...(isMac ? { type: 'panel' } : {}),
      });
      if (!isMac) window.setMenuBarVisibility(false);
      window.on('page-title-updated', (event) => event.preventDefault());
      const contents = window.webContents;
      followZoom(contents);
      const recovery = attachLoadRecovery(contents, {
        appUrl: appUrl.href,
        retryUrl: loading.retryUrl,
        canRecover: () => offline?.canCapture() ?? false,
        recover: () => {
          offline?.connectionLost();
          return loading.recover();
        },
        isWebApp: () => runInPage(contents.mainFrame, IS_WEB_APP),
        isNetworkUp: () => net.isOnline(),
        reach: async () => offline?.reach() ?? 'yes',
        opening: openingScreenFor(window),
        isDark,
        now: () => Date.now(),
        setTimeout: (callback, ms) => setTimeout(callback, ms),
      });
      return { window, load: recovery.load };
    },
    showWhenReady,
    workArea: activeWorkArea,
    zoom: zoom.factor,
    readSize: () => readUserFile(CAPTURE_SIZE_FILE),
    writeSize: (size) => writeUserFile(CAPTURE_SIZE_FILE, size),
    isDark,
    paint: (window) => {
      window.setBackgroundColor(PAGE_COLORS[isDark() ? 'dark' : 'light']);
      if (!isMac) window.setTitleBarOverlay(overlayFor(isDark()));
    },
    confirmClose: async (window) => {
      const { response } = await dialog.showMessageBox(window, {
        type: 'none',
        title: 'Quick capture',
        message: 'Close without saving?',
        detail: 'What you wrote here will be lost.',
        buttons: ['Keep writing', 'Close'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return response === 1;
    },
    isQuitting: () => lifecycle.isQuitting(),
    cancelQuit: () => safeQuit.stay(),
    quit: () => app.quit(),
    openNote: (notePath) => openInApp(new URL(notePath, appUrl.origin).href),
    savedByPage: (notePath) => {
      showNotification('Saved to Notesploy', 'Click to open it.', () =>
        openInApp(new URL(notePath, appUrl.origin).href),
      );
      void refreshAppPages({ keepsLists: true });
    },
    refreshMainWindow: leaveSignInPages,
    notify: showNotification,
    onCaptureSaved: () => loginItemOffer.captured(),
    onClosed: () => lifecycle.otherWindowClosed(),
    log: (message) => console.error(message),
  });

  function openDeepLink(link: DeepLink | null): void {
    if (!link) return;
    if (!mainWindowRef) {
      // No window yet: the first page load picks the link up.
      pendingLink = link;
      return;
    }
    if (link.type === 'auth') {
      void browserSignIn.handleAuthCode(link.code);
      // Back to the window it was started from.
      if (!captureWindow.showBrowserSignIn()) openMainWindow();
      return;
    }
    if (isShareLink(link)) void captureWindow.startWith(sharedText(link.path));
    else openInApp(new URL(link.path, appUrl.origin).href);
  }

  // Global shortcut, tray and File menu: the quick capture form with what is on the clipboard.
  function quickCapture(): void {
    void captureWindow.start();
  }

  // Held at this level so the tray icon is not garbage collected while the app runs.
  let _tray: TrayLike | undefined;
  // Set once the app is ready.
  let shortcut: ShortcutSetting | undefined;
  // As it was built, for the list of keyboard shortcuts.
  let appMenu: MenuItemConstructorOptions[] = [];
  const isStoreInstall = process.windowsStore === true;

  const loginItem = createLoginItem({
    platform: process.platform,
    isPackaged: app.isPackaged,
    isStoreInstall,
    execPath: process.execPath,
    app,
    files: {
      exists: (file) => fs.existsSync(file),
      read: (file) => fs.readFileSync(file, 'utf8'),
      write: (file, contents) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, contents);
      },
      remove: (file) => fs.rmSync(file, { force: true }),
    },
    windowsName: WINDOWS_APP_USER_MODEL_ID,
    autostartFolder: path.join(
      process.env.XDG_CONFIG_HOME || path.join(app.getPath('home'), '.config'),
      'autostart',
    ),
  });

  // New versions, whether they install themselves or not (updates.ts).
  const updateNotice = createUpdateNotice({
    isPackaged: app.isPackaged,
    isStoreInstall,
    platform: process.platform,
    arch: process.arch,
    currentVersion: app.getVersion(),
    async readReleases() {
      const response = await session.defaultSession.fetch(RELEASES_URL, {
        bypassCustomProtocolHandlers: true,
        credentials: 'omit',
        headers: { Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(RELEASES_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    },
    lastAnnounced: () => readUserFile(ANNOUNCED_VERSION_FILE),
    setAnnounced: (version) => writeUserFile(ANNOUNCED_VERSION_FILE, version),
    onChange: (found, isNews) => updates.found(found, isNews),
    setTimeout: (callback, ms) => setTimeout(callback, ms),
  });
  const updates = createUpdates({
    currentVersion: app.getVersion(),
    isStoreInstall,
    autoUpdater,
    lookNow: () => updateNotice.checkNow(),
    openUrl: (url) => openExternal(url),
    leaveFor: (restart) => safeQuit.leaveFor(restart),
    notify: showNotification,
    onChange: () => {
      settings.changed();
      // The menu also shows whether the new version is still being fetched.
      updateTrayMenu();
    },
  });

  const shortcutWindow = createShortcutWindow({
    platform: process.platform,
    ipcMain,
    createWindow: () => {
      const scale = Math.min(zoom.factor(), 2);
      const window = new BrowserWindow({
        title: 'Quick capture shortcut',
        width: Math.round(SHORTCUT_WINDOW_SIZE.width * scale),
        height: Math.round(SHORTCUT_WINDOW_SIZE.height * scale),
        useContentSize: true,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        ...windowChrome(),
        webPreferences: {
          ...securePreferences(),
          preload: path.join(__dirname, 'shortcut-window-preload.cjs'),
        },
      });
      // Alt would open the menu bar instead of being recorded.
      if (!isMac) window.removeMenu();
      window.on('page-title-updated', (event) => event.preventDefault());
      window.webContents.on('did-navigate', () =>
        zoom.pageShown(window.webContents),
      );
      showWhenReady(window);
      return window;
    },
    shortcut: () => shortcut,
    isDark,
    onChange: () => settings.changed(),
  });

  // What the Settings page and the tray menu show and change (settings-service.ts).
  const settings = createSettingsService({
    version: app.getVersion(),
    platform: process.platform,
    shortcut: () => shortcut,
    offline: () => offline,
    setKeepCopy: async (keep) => {
      rememberKeepCopy(keep);
      await offline?.setKeepCopy(keep);
    },
    loginItem,
    // Without a tray, closing the window always quits. On macOS it never does.
    keepRunning: () => (isMac || !trayReady ? null : !quitOnClose),
    setKeepRunning: (keep) => {
      quitOnClose = !keep;
      if (keep) fs.rmSync(userDataFile(QUIT_ON_CLOSE_FILE), { force: true });
      else writeUserFile(QUIT_ON_CLOSE_FILE, '');
    },
    updates,
    recordShortcut: () => shortcutWindow.open(),
    reviewChanges: () => void dialogs?.review(),
    quickCapture,
    onCopyUpdated: (isUpdated) => {
      if (!focusedAppWindow()) dialogs?.copyUpdated(isUpdated);
    },
    onChange: (current) => {
      updateTrayMenu();
      for (const { webContents } of BrowserWindow.getAllWindows()) {
        if (isAllowedOrigin(webContents.getURL(), appUrl.origin)) {
          webContents.send(SETTINGS_CHANGED_CHANNEL, current);
        }
      }
    },
  });
  answerSettings({ ipcMain, isFromApp, settings });

  // Quick capture is no use after a restart when the app is not running.
  const loginItemOffer = createLoginItemOffer({
    loginItem,
    read: () => readUserFile(CAPTURES_SAVED_FILE),
    write: (text) => writeUserFile(CAPTURES_SAVED_FILE, text),
    offer: (shown) =>
      showNotification(
        'Keep quick capture ready after a restart?',
        'Click to open Notesploy in the background when you sign in to this computer.',
        () => void openAtLogin(),
        shown,
      ),
  });

  async function openAtLogin(): Promise<void> {
    const reply = await changeSetting({ name: 'startAtLogin', value: true });
    if (!reply.ok) return;
    showNotification(
      'Quick capture is ready after every restart',
      'You can change this in the tray menu.',
    );
  }

  function tell(message: string, detail?: string): void {
    const box = { type: 'none' as const, title: 'Notesploy', noLink: true };
    void dialog.showMessageBox({ ...box, message, detail });
  }

  /** A choice from the menu. What went wrong is said in a box. */
  async function changeSetting(
    change: DesktopSettingChange,
  ): Promise<DesktopSettingsReply> {
    const reply = await settings.set(change);
    // Also after a refusal: the menu has already marked what was clicked.
    updateTrayMenu();
    if (!reply.ok) tell('This setting has not changed', reply.message);
    return reply;
  }

  function trayMenu(): TrayMenuOptions | undefined {
    const current = settings.read();
    if (!current) return undefined;
    return {
      platform: process.platform,
      version: current.version,
      shortcut: current.shortcut.choice,
      shortcutWorks: current.shortcut.works,
      update: current.update,
      canInstall: updates.answer().state !== 'downloading',
      waiting: current.offlineCopy.waiting,
      attention: current.offlineCopy.attention,
      startAtLogin: current.startAtLogin,
      keepRunning: current.keepRunning,
      onInstallUpdate: () => updates.install(),
      onReview: () => void dialogs?.review(),
      onOpen: () => openMainWindow(),
      onQuickCapture: quickCapture,
      onChooseShortcut: chooseShortcut,
      onRecordShortcut: () => shortcutWindow.open(),
      onOpenLibrary: () => openInApp(new URL('/library', appUrl.origin).href),
      onOfflineCopy: () => void dialogs?.showCopy(),
      onOpenSettings: () => openInApp(new URL('/settings', appUrl.origin).href),
      onStartAtLogin: (value) =>
        void changeSetting({ name: 'startAtLogin', value }),
      onKeepRunning: (value) =>
        void changeSetting({ name: 'keepRunning', value }),
      onCheckForUpdates: () => void checkForUpdates(),
      onKeyboardShortcuts: showKeyboardShortcuts,
      onSendFeedback: sendFeedback,
      onQuit: () => app.quit(),
    };
  }

  function updateTrayMenu(): void {
    const menu = _tray && trayMenu();
    if (_tray && menu) setTrayMenu(_tray, Menu, menu);
  }

  // The tray is the way back to the app on Windows and Linux, and on macOS when the window is hidden.
  // If it cannot be created, closing the window quits instead (see background.ts).
  function makeTray(): void {
    const menu = trayMenu();
    if (!menu) return;
    try {
      _tray?.destroy();
      _tray = undefined;
      _tray = createTray({
        Tray,
        Menu,
        nativeImage,
        iconPath: trayIconPath(process.platform, iconsDirectory, getAppIcon()),
        menu,
      });
    } catch (error) {
      console.error(
        'Could not create the tray icon:',
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  function showKeyboardShortcuts(): void {
    if (!shortcut) return;
    const quickCaptureKeys = {
      choice: shortcut.choice(),
      works: shortcut.isWorking(),
    };
    const lines = shortcutLines({
      platform: process.platform,
      menu: appMenu,
      quickCapture: quickCaptureKeys,
    });
    tell('Keyboard shortcuts', lines.join('\n'));
  }

  // The form in Settings needs somebody who is signed in. Everybody else can write an email.
  function sendFeedback(): void {
    const page = appPage();
    if (!page || isWorkspacePath(new URL(page.getURL()).pathname)) {
      openInApp(new URL('/settings/help', appUrl.origin).href);
      return;
    }
    const subject = `Notesploy ${app.getVersion()} (${process.platform})`;
    openExternal(
      `${FEEDBACK_EMAIL_URL}?subject=${encodeURIComponent(subject)}`,
    );
  }

  async function checkForUpdates(): Promise<void> {
    const { message, detail, action } = updates.describe(await updates.check());
    const { response } = await dialog.showMessageBox({
      type: 'none',
      title: 'Notesploy',
      message,
      detail,
      buttons: action === undefined ? ['OK'] : ['Later', action],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (response === 1) updates.install();
  }

  function chooseShortcut(choice: string): void {
    if (!shortcut) return;
    const chosen = shortcut.choose(choice);
    settings.changed();
    // Also after a failure: the menu has already marked what was clicked.
    updateTrayMenu();
    if (chosen) return;
    const label = (keys: string) => shortcutLabel(keys, process.platform);
    void dialog
      .showMessageBox({
        type: 'none',
        title: 'Notesploy',
        message: `Another app already uses ${label(choice)}`,
        detail: shortcut.isWorking()
          ? `The quick capture shortcut has not changed: ${label(shortcut.choice())}.`
          : 'Choose another shortcut for quick capture.',
        buttons: ['OK', 'Other keys…'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      .then(({ response }) => {
        if (response === 1) shortcutWindow.open();
      });
  }

  // Said once for the same keys. The tray menu goes on saying so.
  function reportTakenShortcut(): void {
    const told = readUserFile(SHORTCUT_TAKEN_FILE) ?? '';
    const taken = !shortcut || shortcut.isWorking() ? '' : shortcut.choice();
    if (taken === told) return;
    writeUserFile(SHORTCUT_TAKEN_FILE, taken);
    if (taken === '') return;
    showNotification(
      'The quick capture shortcut does not work',
      `Another app already uses ${shortcutLabel(taken, process.platform)}. Click to choose other keys.`,
      () => shortcutWindow.open(),
    );
  }

  void app.whenReady().then(async () => {
    // A Microsoft Store install already has an id from its package.
    if (process.platform === 'win32' && !process.windowsStore) {
      app.setAppUserModelId(WINDOWS_APP_USER_MODEL_ID);
    }

    Menu.setApplicationMenu(
      Menu.buildFromTemplate(
        (appMenu = buildAppMenuTemplate({
          platform: process.platform,
          isPackaged: app.isPackaged,
          appName: 'Notesploy',
          onPrint: () => focusedPage()?.print(),
          onQuickCapture: quickCapture,
          onOfflineCopy: () => void dialogs?.showCopy(),
          onOpenSettings: () =>
            openInApp(new URL('/settings', appUrl.origin).href),
          // These keys work in the quick capture window too, but are not for it.
          onBack: () => goInHistory(focusedAppWindow(), -1),
          onForward: () => goInHistory(focusedAppWindow(), 1),
          onFind: () => focusedAppWindow()?.findBar.open(),
          onFindNext: () => focusedAppWindow()?.findBar.next(),
          onFindPrevious: () => focusedAppWindow()?.findBar.previous(),
          onReload: (ignoringCache) =>
            reload(BrowserWindow.getFocusedWindow(), ignoringCache),
          onZoom: (step) => {
            const contents = focusedPage();
            if (contents) changeZoom(contents, step);
          },
          onOpenLink: (url) => openExternal(url),
          onKeyboardShortcuts: showKeyboardShortcuts,
          onSendFeedback: sendFeedback,
          onCheckForUpdates: isStoreInstall
            ? undefined
            : () => void checkForUpdates(),
        })),
      ),
    );
    app.dock?.setIcon(getAppIcon());
    nativeTheme.on('updated', () => {
      const icon = getAppIcon();
      if (app.dock) {
        app.dock.setIcon(icon);
      } else {
        for (const window of BrowserWindow.getAllWindows()) {
          window.setIcon(icon);
        }
      }
    });

    session.defaultSession.setPermissionRequestHandler(
      (_contents, permission, callback, details) => {
        callback(isAllowedPermission(permission, details.requestingUrl));
      },
    );
    session.defaultSession.setPermissionCheckHandler(
      (_contents, permission, requestingOrigin) =>
        isAllowedPermission(permission, requestingOrigin),
    );

    attachDownloadHandler({
      session: session.defaultSession,
      appOrigin: appUrl.origin,
      downloadsPath: app.getPath('downloads'),
      showNotification: ({ title, body, onClick }) =>
        showNotification(title, body, onClick),
      showItemInFolder: (fullPath) => shell.showItemInFolder(fullPath),
    });

    const mode = startOfflineMode();
    // Reading the copy takes a few milliseconds. Neither a failure nor a system key store that is
    // waiting for the user may keep the app from opening.
    await Promise.race([
      mode.open().catch((error: Error) => {
        console.error('Could not open the offline copy:', error.message);
      }),
      new Promise((resolve) => setTimeout(resolve, OPEN_COPY_WITHIN_MS)),
    ]);
    // Changes the page makes on the server itself; the copy follows soon after.
    session.defaultSession.webRequest.onCompleted(
      { urls: [`${appUrl.origin}/*`] },
      (details) => {
        if (details.statusCode >= 400) return;
        const { pathname } = new URL(details.url);
        const changes =
          details.method === 'POST'
            ? pathname.endsWith('.data')
            : ['PATCH', 'PUT', 'DELETE'].includes(details.method) &&
              /^\/api\/(?!ask\/)/.test(pathname) &&
              // The outbox sends its own requests, and knows what they changed.
              details.webContentsId !== undefined;
        if (!changes) return;
        mode.pageChanged(pathname);
        const by = appWindows.find(
          ({ contents }) => contents.id === details.webContentsId,
        );
        if (by) refreshOthers.changed(by);
      },
    );
    powerMonitor.on('resume', () => mode.checkConnection());
    app.on('will-quit', () => void mode.close());

    // A link that started the app is for the user to see.
    const hidden =
      !pendingLink && startsHidden(process.argv, process.platform, app);
    createWindow(startUrl(), { hidden });

    const keys = createShortcutSetting({
      globalShortcut,
      onTrigger: quickCapture,
      read: () => readUserFile(SHORTCUT_FILE),
      write: (choice) => writeUserFile(SHORTCUT_FILE, choice),
    });
    shortcut = keys;
    app.on('will-quit', () => keys.unregister());

    void lookForTray(
      {
        platform: process.platform,
        run: (command, args) =>
          new Promise((resolve, reject) => {
            execFile(
              command,
              [...args],
              { timeout: TRAY_ANSWER_TIMEOUT_MS },
              (error, output) => (error ? reject(error) : resolve(output)),
            );
          }),
        setTimeout: (callback, ms) => setTimeout(callback, ms),
      },
      (hasTray, isFinal) => {
        // An icon made before a Linux desktop was ready stays out of its tray.
        if (hasTray || !_tray) makeTray();
        trayReady = hasTray && _tray !== undefined;
        showOfflineStatus(mode.status());
        updateTrayMenu();
        // With nothing to open it from, the window must not stay hidden.
        if (hidden && isFinal && !trayReady && !isMac) openMainWindow();
      },
    );

    reportTakenShortcut();

    // On OS X it's common to re-create a window when the dock icon is clicked.
    app.on('activate', () => {
      if (!mainWindowRef || mainWindowRef.isDestroyed()) createWindow();
    });

    startAutoUpdates({
      isPackaged: app.isPackaged,
      isStoreInstall,
      platform: process.platform,
      updateElectronApp,
      updateSourceType: UpdateSourceType.ElectronPublicUpdateService,
      onDownloaded: (version) => updates.downloaded(version),
      log: console,
    });
    updateNotice.start();
  });

  // The app keeps running in the tray when its window closes (see background.ts), so this
  // listener exists only to stop Electron quitting on its own when no window is left.
  app.on('window-all-closed', () => {});
}
