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
  type Session,
  type WebContents,
  type WebPreferences,
} from 'electron';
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
  CANCEL_BROWSER_SIGN_IN_CHANNEL,
  createBrowserSignInIpc,
  START_BROWSER_SIGN_IN_CHANNEL,
} from './browser-sign-in-ipc';
import { createBrowserSignIn, SESSION_COOKIE_NAME } from './browser-sign-in';
import {
  CAPTURE_CHANNEL,
  CAPTURE_NOTICE_CHANNEL,
  CAPTURE_TYPED_CHANNEL,
  captureContent,
  capturePageUrl,
  clipboardContent,
  EARLIER_TEXT_NOTICE,
  parseCapture,
  type CaptureReply,
} from './capture-page';
import { fetchPublicSource, SOURCE_USER_AGENT } from './fetch-source';
import { createFetchSourceHandler } from './fetch-source-ipc';
import { createFindBar, type FindBar } from './find-bar';
import { createLastPage, isWorkspacePath } from './last-page';
import { createActiveNotifications } from './notifications';
import { attachLoadRecovery, type LoadRecovery } from './load-recovery';
import { buildAppMenuTemplate, buildContextMenuTemplate } from './menus';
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
import {
  CONNECTION_LOST_CHANNEL,
  KEEP_OPEN_NOTES_CHANNEL,
  NETWORK_CHANNEL,
  NOTE_SAVED_CHANNEL,
  NOTIFICATION_CHANNEL,
  OFFLINE_STATUS_CHANNEL,
  parseNotification,
  parseSavedNote,
  REVIEW_CHANGES_CHANNEL,
  SAVE_REFUSED_CHANNEL,
  SIGN_OUT_CHANNEL,
} from './page-bridge';
import {
  IS_WEB_APP,
  navigateScript,
  NOTHING_TYPED,
  PAGE_STAYS,
  refreshAfterEditingScript,
  refreshScript,
  runInPage,
} from './page-scripts';
import { buildQuickCaptureUrl, SHARE_PATH } from './quick-capture';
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
import {
  createShortcutSetting,
  shortcutLabel,
  type ShortcutSetting,
} from './shortcut-setting';
import {
  createTray,
  setTrayMenu,
  trayTooltip,
  type TrayLike,
  type TrayMenuOptions,
} from './tray';
import {
  RELEASES_URL,
  startUpdateNotice,
  type NewVersion,
} from './update-notice';
import { startAutoUpdates } from './updater';
import {
  applyMaximized,
  createWindowStateKeeper,
  loadWindowState,
  MIN_HEIGHT,
  MIN_WIDTH,
  windowBoundsOptions,
} from './window-state';
import { nextZoomLevel } from './zoom';

const WINDOW_STATE_FILE = 'window-state.json';
const TRAY_HINT_FILE = 'tray-hint';
const LAST_PAGE_FILE = 'last-page';
const THEME_FILE = 'theme';
const NO_OFFLINE_COPY_FILE = 'no-offline-copy';
const SHORTCUT_FILE = 'quick-capture-shortcut';
// The keys the user has been told about, because another app has them.
const SHORTCUT_TAKEN_FILE = 'shortcut-taken';
const ANNOUNCED_VERSION_FILE = 'announced-version';
const RELEASES_TIMEOUT_MS = 20_000;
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

if (started) {
  // Handle creating/removing shortcuts on Windows when installing/uninstalling.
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
      const ownPath = inAppPath(url, appUrl.origin);
      if (ownPath === undefined) openExternal(url);
      else openInApp(new URL(ownPath, appUrl.origin).href);
      return { action: 'deny' };
    });

    contents.on('context-menu', (_event, params) => {
      const template = buildContextMenuTemplate(params, {
        isPackaged: app.isPackaged,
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
      findBar?.refreshTheme();
      reviewWindow.refreshTheme();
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
      signInRetry.remember(url);
      loadInApp(url);
    },
    log: (message) => {
      if (!app.isPackaged) console.info(message);
    },
  });
  const browserSignInIpc = createBrowserSignInIpc({
    appOrigin: appUrl.origin,
    start: (provider) => browserSignIn.start(provider),
    cancel: () => browserSignIn.cancel(),
  });
  ipcMain.handle(START_BROWSER_SIGN_IN_CHANNEL, (event, provider) =>
    browserSignInIpc.start(event, provider),
  );
  ipcMain.on(CANCEL_BROWSER_SIGN_IN_CHANNEL, (event) =>
    browserSignInIpc.cancel(event),
  );

  // Set once the tray icon exists. Without one, Windows and Linux quit on close (see background.ts).
  let trayReady = false;

  // Closing the window hides it; only Quit (or the OS shutting down) ends the app.
  const lifecycle = createBackgroundLifecycle({
    platform: process.platform,
    app,
    hasTray: () => trayReady,
    onFirstHide: showTrayHint,
    hasShownHint: () => fs.existsSync(userDataFile(TRAY_HINT_FILE)),
    setShownHint: () => writeUserFile(TRAY_HINT_FILE, ''),
  });
  // Electron does not emit before-quit when quitAndInstall() closes the windows; the updater's own
  // event marks the quit so the windows are allowed to close. Windows session-end is handled per window.
  app.on('before-quit', () => lifecycle.markQuitting());
  lifecycle.attachUpdater(autoUpdater);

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
        mainWindowRef !== undefined &&
        !mainWindowRef.isDestroyed() &&
        mainWindowRef.isVisible() &&
        !mainWindowRef.isMinimized(),
      refreshPages: async () => {
        const contents = appPage();
        if (contents) await runInPage(contents.mainFrame, refreshScript());
      },
      onReachable: () => {
        // The offline page has a timer of its own, but there is no need to wait for it.
        if (!mainWindowRef || mainWindowRef.isDestroyed()) return;
        if (mainWindowRef.webContents.getURL().startsWith('data:')) {
          mainLoad?.(signInRetry.current() ?? startUrl());
        }
      },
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
        const contents = appPage();
        if (contents) void runInPage(contents.mainFrame, PAGE_STAYS);
      },
      onStatus: showOfflineStatus,
      onSignedOut: () => {
        lastPage.clear();
        // Its texts belong to the account that is gone.
        reviewWindow.signedOut(mode.status().signInToSend === undefined);
      },
      log: (message) => {
        if (!app.isPackaged) console.info(message);
      },
    });
    offline = mode;
    dialogs = createOfflineDialogs({
      offline: {
        ...mode,
        setKeepCopy: (keep) => {
          // Remembered for the next start.
          if (keep)
            fs.rmSync(userDataFile(NO_OFFLINE_COPY_FILE), { force: true });
          else writeUserFile(NO_OFFLINE_COPY_FILE, '');
          return mode.setKeepCopy(keep);
        },
      },
      ask: async (box) => {
        const options = {
          type: 'none' as const,
          title: 'Notesploy',
          noLink: true,
          ...box,
        };
        const parent = focusMainWindow();
        const { response } = await (parent
          ? dialog.showMessageBox(parent, options)
          : dialog.showMessageBox(options));
        return response;
      },
      showDeck: (deck) => reviewWindow.open(deck),
      copyText: (text) => clipboard.writeText(text),
      isFocused: () => isMainWindowFocused(),
      notify: (title, body) =>
        showNotification(title, body, () => openMainWindow()),
      now: () => Date.now(),
    });
    return mode;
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
          zoomFactor: Math.min(main?.webContents.getZoomFactor() ?? 1, 2),
        },
      });
      if (!isMac) window.setMenuBarVisibility(false);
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
    isFocused: () => isMainWindowFocused() || reviewWindow.isFocused(),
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

  function showOfflineStatus(status: OfflineStatus): void {
    _tray?.setToolTip(trayTooltip(status));
    appPage()?.send(OFFLINE_STATUS_CHANNEL, status);
    reviewWindow.refresh();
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
    if (!isFromApp(event)) return;
    if (up === true) offline?.checkConnection();
    if (up === false) offline?.connectionLost();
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
    showNotification(request.title, request.body, () => openMainWindow());
  });
  // Only from the form this process itself put into the quick capture window.
  function isFromCaptureForm(event: {
    sender: WebContents;
    senderFrame: { url: string } | null;
  }): boolean {
    return (
      captureForm !== undefined &&
      event.sender === captureState?.window.webContents &&
      event.senderFrame?.url === captureForm
    );
  }
  ipcMain.on(CAPTURE_TYPED_CHANNEL, (event, hasOwnText: unknown) => {
    if (isFromCaptureForm(event)) captureTyped = hasOwnText === true;
  });
  ipcMain.handle(
    CAPTURE_CHANNEL,
    async (event, value: unknown): Promise<CaptureReply> => {
      const failed = {
        ok: false,
        message: 'This could not be kept. Your text is still here.',
      } as const;
      if (!offline || !isFromCaptureForm(event)) return failed;
      const check = parseCapture(value);
      if (!check.ok) return check;
      try {
        await offline.capture(check.capture);
        return { ok: true };
      } catch {
        return failed;
      }
    },
  );

  // Active notifications are held so they are not garbage collected before a click. An entry is
  // released when the notification closes, is clicked or fails (on Windows 'close' may not fire),
  // and the set is capped so a burst of notifications cannot grow it without limit.
  const activeNotifications = createActiveNotifications<Notification>();
  function showNotification(
    title: string,
    body: string,
    onClick?: () => void,
  ): void {
    if (!Notification.isSupported()) return;
    const notification = new Notification({ title, body });
    activeNotifications.hold(notification, onClick);
    notification.show();
  }

  function showTrayHint() {
    showNotification(
      'Notesploy is still running',
      'Open it from the tray icon. Quit from the tray menu to close it.',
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
  let findBar: FindBar | undefined;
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

  // A page may have text that is not saved yet. Electron would silently refuse to leave it.
  function askBeforeLeaving(
    window: BrowserWindow,
    recovery: LoadRecovery,
  ): void {
    window.webContents.on('will-prevent-unload', (event) => {
      // It may be hidden in the tray, and the question is about what it shows.
      showWindow(window);
      const choice = dialog.showMessageBoxSync(window, {
        type: 'warning',
        title: 'Notesploy',
        message: 'Your last change is not saved yet',
        detail: 'If you leave this page now, that change is lost.',
        buttons: ['Stay', 'Leave anyway'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (choice === 1) {
        event.preventDefault();
        recovery.restartTimers();
      } else {
        lifecycle.cancelQuit();
      }
    });
  }

  // Back and forward skip the offline page, which leaves data: entries in the history.
  function goInHistory(step: -1 | 1): void {
    const history = appPage()?.navigationHistory;
    if (!history) return;
    for (
      let index = history.getActiveIndex() + step;
      index >= 0 && index < history.length();
      index += step
    ) {
      if (!isAllowedOrigin(history.getEntryAtIndex(index).url, appUrl.origin)) {
        continue;
      }
      history.goToIndex(index);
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

  function createWindow(firstUrl: string = startUrl()): BrowserWindow {
    const savedState = loadWindowState({
      readFile: () => fs.readFileSync(userDataFile(WINDOW_STATE_FILE), 'utf8'),
      displays: screen.getAllDisplays(),
    });

    const mainWindow = new BrowserWindow({
      title: 'Notesploy',
      ...windowBoundsOptions(savedState),
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      ...windowChrome(),
    });

    if (!isMac) mainWindow.setMenuBarVisibility(false);
    applyMaximized(mainWindow, savedState);
    windowStateKeeper.track(mainWindow);
    lifecycle.attach(mainWindow);

    mainWindow.on('page-title-updated', (event) => event.preventDefault());
    showWhenReady(mainWindow);

    if (!app.isPackaged) {
      mainWindow.webContents.once('did-navigate', (_event, url, status) => {
        console.info(
          `Notesploy navigation: HTTP ${status} ${new URL(url).origin}`,
        );
      });
    }

    // Attached before the first load so a failed or stalled load shows the offline page. Its
    // Try again goes to the pending deep link when there is one.
    const recovery = attachLoadRecovery(mainWindow.webContents, {
      appUrl: appUrl.href,
      retryUrl: () => signInRetry.current() ?? startUrl(),
      canRecover: () => offline?.canShowPages() ?? false,
      recover: (url) => {
        if (!offline?.canShowPages()) return undefined;
        offline.connectionLost();
        const page = URL.parse(url);
        return page && isWorkspacePath(page.pathname)
          ? url
          : new URL('/library', appUrl.origin).href;
      },
      isWebApp: () => runInPage(mainWindow.webContents.mainFrame, IS_WEB_APP),
      isDark,
      now: () => Date.now(),
      setTimeout: (callback, ms) => setTimeout(callback, ms),
    });
    mainLoad = recovery.load;
    mainWindowRef = mainWindow;

    const contents = mainWindow.webContents;
    findBar = createFindBar({
      window: mainWindow,
      WebContentsView,
      ipcMain,
      preloadPath: path.join(__dirname, 'find-bar-preload.cjs'),
      isDark,
      devTools: !app.isPackaged,
    });

    contents.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown') pageUsed = true;
    });
    // Fingers as well as the mouse.
    contents.on('input-event', (_event, { type }) => {
      if (USES_PAGE.has(type)) pageUsed = true;
    });
    contents.on('zoom-changed', (_event, direction) => {
      contents.setZoomLevel(nextZoomLevel(contents.getZoomLevel(), direction));
    });
    // The back and forward buttons of a mouse or keyboard, and the swipe on a Mac trackpad.
    mainWindow.on('app-command', (event, command) => {
      if (command !== 'browser-backward' && command !== 'browser-forward') {
        return;
      }
      event.preventDefault();
      goInHistory(command === 'browser-backward' ? -1 : 1);
    });
    mainWindow.on('swipe', (_event, direction) => {
      if (direction === 'left') goInHistory(-1);
      if (direction === 'right') goInHistory(1);
    });
    mainWindow.on('focus', () => {
      leftAt = undefined;
      offline?.focused();
    });
    mainWindow.on('blur', () => {
      leftAt = Date.now();
    });
    askBeforeLeaving(mainWindow, recovery);

    const pageShown = (url: string) => {
      lastPage.record(url, appUrl.origin);
      if (isAllowedOrigin(url, appUrl.origin)) {
        offline?.pageOpened(new URL(url).pathname);
      }
    };
    contents.on('did-navigate', (_event, url, status) => {
      pageUsed = false;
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
      const target = offline.takePendingPath();
      void (async () => {
        // The copy holds the Library as a whole page; any other page opens inside it.
        if (target !== undefined) {
          await runInPage(contents.mainFrame, navigateScript(target));
        }
        offline?.opened();
      })();
    });

    // A deep link waits until the Notesploy origin itself has loaded. The offline page also
    // finishes loading, so its finish is ignored and the link stays pending for the retry.
    mainWindow.webContents.on('did-finish-load', () => {
      const current = mainWindow.webContents.getURL();
      signInRetry.pageLoaded(current, appUrl.origin);
      if (!isAllowedOrigin(current, appUrl.origin)) return;
      const link = pendingLink;
      if (!link) return;
      pendingLink = null;
      // The page is already at the link's target (the offline retry went there): nothing to reload.
      if (link.type === 'open' && pendingTargetFor(link) === current) return;
      openDeepLink(link);
    });

    offline?.openFromCopy();
    recovery.load(firstUrl);
    return mainWindow;
  }

  // The main window, not a quick capture window that may also be open.
  const isMainWindowFocused = () =>
    mainWindowRef?.isDestroyed() === false && mainWindowRef.isFocused();

  function focusMainWindow(): BrowserWindow | undefined {
    const window =
      mainWindowRef && !mainWindowRef.isDestroyed() ? mainWindowRef : undefined;
    if (window) showWindow(window);
    return window;
  }

  // Shows the main window (creating it when needed) and loads a page in it from the start. Needed
  // when the account changes; everything else goes through openInApp.
  function loadInApp(target: string): void {
    if (focusMainWindow()) mainLoad?.(target);
    else createWindow(target);
  }

  // Shows the main window and opens a page in it, as a link inside the page would. Used by deep
  // links and Settings, which are explicit requests to go to a page.
  function openInApp(target: string): void {
    const page = focusMainWindow() ? appPage() : undefined;
    const { pathname, search, hash } = new URL(target);
    if (!page || !isWorkspacePath(pathname)) {
      loadInApp(target);
      return;
    }
    // The frame itself, because the whole page counts as loading until its last picture is there.
    void runInPage(
      page.mainFrame,
      navigateScript(pathname + search + hash, 1_000),
    ).then((opened) => {
      if (!opened) loadInApp(target);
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

  // Quick capture opens in its own small window, so the page the user is on keeps its unsaved text.
  let captureState:
    | { window: BrowserWindow; load(url: string): void }
    | undefined;

  // The last capture page loaded. The offline page's Try again returns to it, so the capture survives.
  let captureUrl = appUrl.href;
  // The clipboard it was made from, if it was.
  let captureText: string | undefined;
  // The address of the shell's own capture form, while the window shows it (see capture-page.ts).
  let captureForm: string | undefined;
  // The form holds text that exists nowhere else.
  let captureTyped = false;

  // The form is used instead of the share page while Notesploy cannot be reached.
  function captureFormUrl(): string | undefined {
    if (!offline?.canCapture()) return undefined;
    const content =
      captureText === undefined
        ? captureContent(captureUrl)
        : clipboardContent(captureText);
    captureForm = capturePageUrl(content, isDark());
    captureTyped = false;
    return captureForm;
  }

  function openQuickCaptureWindow(url: string, text?: string): void {
    const open = captureState?.window;
    if (
      captureForm !== undefined &&
      captureTyped &&
      open?.isDestroyed() === false
    ) {
      showWindow(open);
      open.webContents.send(CAPTURE_NOTICE_CHANNEL, EARLIER_TEXT_NOTICE);
      return;
    }
    captureUrl = url;
    captureText = text;
    captureForm = undefined;
    captureTyped = false;
    const target = (offline?.status().offline && captureFormUrl()) || url;
    if (captureState && !captureState.window.isDestroyed()) {
      showWindow(captureState.window);
      captureState.load(target);
      return;
    }
    const captureWindow = new BrowserWindow({
      title: 'Notesploy',
      width: 560,
      height: 720,
      minWidth: 420,
      minHeight: 480,
      ...windowChrome(),
    });
    if (!isMac) captureWindow.setMenuBarVisibility(false);
    captureWindow.on('page-title-updated', (event) => event.preventDefault());
    showWhenReady(captureWindow);
    const recovery = attachLoadRecovery(captureWindow.webContents, {
      appUrl: appUrl.href,
      retryUrl: () => captureUrl,
      canRecover: () => offline?.canCapture() ?? false,
      recover: () => {
        offline?.connectionLost();
        return captureFormUrl();
      },
      isWebApp: () =>
        runInPage(captureWindow.webContents.mainFrame, IS_WEB_APP),
      isDark,
      now: () => Date.now(),
      setTimeout: (callback, ms) => setTimeout(callback, ms),
    });
    captureWindow.on('closed', () => {
      if (captureState?.window === captureWindow) captureState = undefined;
    });
    askBeforeLeaving(captureWindow, recovery);
    captureState = { window: captureWindow, load: recovery.load };
    recovery.load(target);
  }

  function openDeepLink(link: DeepLink | null): void {
    if (!link) return;
    if (!mainWindowRef) {
      // No window yet: the first page load picks the link up.
      pendingLink = link;
      return;
    }
    if (link.type === 'auth') {
      void browserSignIn.handleAuthCode(link.code);
      openMainWindow();
      return;
    }
    const target = new URL(link.path, appUrl.origin).href;
    if (isShareLink(link)) openQuickCaptureWindow(target);
    else openInApp(target);
  }

  // Global shortcut, tray and File menu: open the share page with whatever link or text is on the
  // clipboard, in a separate quick capture window. The clipboard read is asynchronous in Electron 45.
  function quickCapture(): void {
    void clipboard
      .readText()
      .then((text) =>
        openQuickCaptureWindow(buildQuickCaptureUrl(appUrl.origin, text), text),
      )
      .catch((error: Error) => {
        console.error('Could not read the clipboard:', error.message);
      });
  }

  // Held at this level so the tray icon is not garbage collected while the app runs.
  let _tray: TrayLike | undefined;
  let newVersion: NewVersion | undefined;

  function trayMenu(shortcut: ShortcutSetting): TrayMenuOptions {
    return {
      platform: process.platform,
      shortcut: shortcut.choice(),
      shortcutWorks: shortcut.isWorking(),
      newVersion: newVersion?.version,
      onOpen: () => openMainWindow(),
      onQuickCapture: quickCapture,
      onOpenLibrary: () =>
        openMainWindow(new URL('/library', appUrl.origin).href),
      onOfflineCopy: () => void dialogs?.showCopy(),
      onChooseShortcut: (choice) => chooseShortcut(shortcut, choice),
      onGetNewVersion: openNewVersion,
      onQuit: () => app.quit(),
    };
  }

  function updateTrayMenu(shortcut: ShortcutSetting): void {
    if (_tray) setTrayMenu(_tray, Menu, trayMenu(shortcut));
  }

  function openNewVersion(): void {
    if (newVersion) openExternal(newVersion.url);
  }

  function chooseShortcut(shortcut: ShortcutSetting, choice: string): void {
    const chosen = shortcut.choose(choice);
    // Also after a failure: the menu has already marked what was clicked.
    updateTrayMenu(shortcut);
    if (chosen) return;
    const label = (keys: string) => shortcutLabel(keys, process.platform);
    void dialog.showMessageBox({
      type: 'none',
      title: 'Notesploy',
      message: `Another app already uses ${label(choice)}`,
      detail: shortcut.isWorking()
        ? `The quick capture shortcut has not changed: ${label(shortcut.choice())}.`
        : 'Choose another shortcut for quick capture.',
      noLink: true,
    });
  }

  // Said once for the same keys. The tray menu goes on saying so.
  function reportTakenShortcut(shortcut: ShortcutSetting): void {
    const told = readUserFile(SHORTCUT_TAKEN_FILE) ?? '';
    const taken = shortcut.isWorking() ? '' : shortcut.choice();
    if (taken === told) return;
    writeUserFile(SHORTCUT_TAKEN_FILE, taken);
    if (taken === '') return;
    showNotification(
      'The quick capture shortcut does not work',
      `Another app already uses ${shortcutLabel(taken, process.platform)}. Choose another one in the tray menu.`,
    );
  }

  void app.whenReady().then(async () => {
    // A Microsoft Store install already has an id from its package.
    if (process.platform === 'win32' && !process.windowsStore) {
      app.setAppUserModelId(WINDOWS_APP_USER_MODEL_ID);
    }

    Menu.setApplicationMenu(
      Menu.buildFromTemplate(
        buildAppMenuTemplate({
          platform: process.platform,
          isPackaged: app.isPackaged,
          appName: 'Notesploy',
          onPrint: () => focusedPage()?.print(),
          onQuickCapture: quickCapture,
          onOfflineCopy: () => void dialogs?.showCopy(),
          onOpenSettings: () =>
            openInApp(new URL('/settings', appUrl.origin).href),
          // These keys work in the quick capture window too, but mean the main window.
          onBack: () => {
            if (isMainWindowFocused()) goInHistory(-1);
          },
          onForward: () => {
            if (isMainWindowFocused()) goInHistory(1);
          },
          onFind: () => {
            if (isMainWindowFocused()) findBar?.open();
          },
          onOpenLink: (url) => openExternal(url),
        }),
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
        if (changes) mode.pageChanged(pathname);
      },
    );
    powerMonitor.on('resume', () => mode.checkConnection());
    app.on('will-quit', () => void mode.close());

    createWindow();

    const shortcut = createShortcutSetting({
      globalShortcut,
      onTrigger: quickCapture,
      read: () => readUserFile(SHORTCUT_FILE),
      write: (choice) => writeUserFile(SHORTCUT_FILE, choice),
    });
    app.on('will-quit', () => shortcut.unregister());

    // The tray is the way back to the app on Windows and Linux, and on macOS when the window is hidden.
    // If it cannot be created, closing the window quits instead (see background.ts).
    try {
      _tray = createTray({
        Tray,
        Menu,
        nativeImage,
        iconPath: getAppIcon(),
        menu: trayMenu(shortcut),
      });
      trayReady = true;
      showOfflineStatus(mode.status());
    } catch (error) {
      console.error(
        'Could not create the tray icon:',
        error instanceof Error ? error.message : String(error),
      );
    }

    reportTakenShortcut(shortcut);

    // On OS X it's common to re-create a window when the dock icon is clicked.
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });

    startAutoUpdates({
      isPackaged: app.isPackaged,
      isStoreInstall: process.windowsStore === true,
      platform: process.platform,
      updateElectronApp,
      updateSourceType: UpdateSourceType.ElectronPublicUpdateService,
      log: console,
    });
    startUpdateNotice({
      isPackaged: app.isPackaged,
      isStoreInstall: process.windowsStore === true,
      platform: process.platform,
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
      onChange: (found, isNews) => {
        newVersion = found;
        updateTrayMenu(shortcut);
        if (!found || !isNews) return;
        showNotification(
          `Notesploy ${found.version} is available`,
          'Click to open the download page. It is also in the tray menu.',
          openNewVersion,
        );
      },
      setTimeout: (callback, ms) => setTimeout(callback, ms),
    });
  });

  // The app keeps running in the tray when its window closes (see background.ts), so this
  // listener exists only to stop Electron quitting on its own when no window is left.
  app.on('window-all-closed', () => {});
}
