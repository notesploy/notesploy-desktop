import {
  app,
  autoUpdater,
  BrowserWindow,
  clipboard,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  screen,
  session,
  shell,
  Tray,
  type BrowserWindowConstructorOptions,
  type Session,
  type WebPreferences,
} from 'electron';
import { createHash, randomBytes } from 'node:crypto';
import dns from 'node:dns';
import fs from 'node:fs';
import path from 'node:path';
import started from 'electron-squirrel-startup';
import { updateElectronApp, UpdateSourceType } from 'update-electron-app';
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
import { createBrowserSignIn } from './browser-sign-in';
import { fetchPublicSource, SOURCE_USER_AGENT } from './fetch-source';
import { createFetchSourceHandler } from './fetch-source-ipc';
import { createActiveNotifications } from './notifications';
import { attachLoadRecovery } from './load-recovery';
import { buildAppMenuTemplate, buildContextMenuTemplate } from './menus';
import {
  buildQuickCaptureUrl,
  QUICK_CAPTURE_ACCELERATOR,
  registerQuickCaptureShortcut,
} from './quick-capture';
import {
  guardFrameNavigation,
  isAllowedConsentRedirect,
  isAllowedOrigin,
  isSafeExternalUrl,
} from './security';
import { createSignInRetryTarget } from './retry-target';
import { createTray, type TrayLike } from './tray';
import { startAutoUpdates } from './updater';
import {
  applyMaximized,
  createWindowStateKeeper,
  loadWindowState,
  MIN_HEIGHT,
  MIN_WIDTH,
  windowBoundsOptions,
} from './window-state';

const WINDOW_STATE_FILE = 'window-state.json';
const TRAY_HINT_FILE = 'tray-hint';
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
      else focusMainWindow();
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
      openExternal(url);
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
    if (isMac || (theme !== 'dark' && theme !== 'light')) return;
    if (!isAllowedOrigin(event.senderFrame?.url ?? '', appUrl.origin)) return;
    BrowserWindow.fromWebContents(event.sender)?.setTitleBarOverlay(
      overlayFor(theme === 'dark'),
    );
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
    setSessionCookie: (cookie) => session.defaultSession.cookies.set(cookie),
    loadApp: (url) => {
      signInRetry.remember(url);
      openInApp(url);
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
    setShownHint: () => {
      try {
        fs.writeFileSync(userDataFile(TRAY_HINT_FILE), '');
      } catch {
        // The hint is best effort; it may show again next time.
      }
    },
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
      titleBarOverlay: isMac
        ? true
        : overlayFor(nativeTheme.shouldUseDarkColors),
      ...(isMac
        ? { trafficLightPosition: { x: 14, y: 13 } }
        : { icon: getAppIcon() }),
      webPreferences: securePreferences(),
    };
  }

  // Loads a page through the recovery wrapper, which arms the stall timer for app pages.
  let mainLoad: ((url: string) => void) | undefined;
  let mainWindowRef: BrowserWindow | undefined;

  // Where a deep link leads in the app, or undefined for auth links (they navigate nowhere).
  function pendingTargetFor(link: DeepLink): string | undefined {
    return link.type === 'open'
      ? new URL(link.path, appUrl.origin).href
      : undefined;
  }

  // Where a pending deep link leads, or undefined when none is waiting.
  function pendingTargetUrl(): string | undefined {
    return pendingLink ? pendingTargetFor(pendingLink) : undefined;
  }

  function createWindow(startUrl: string = appUrl.href): BrowserWindow {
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
    mainWindow.once('ready-to-show', () => mainWindow.show());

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
      retryUrl: () =>
        signInRetry.current() ?? pendingTargetUrl() ?? appUrl.href,
      isDark: () => nativeTheme.shouldUseDarkColors,
      showWindow: () => {
        if (!mainWindow.isDestroyed()) mainWindow.show();
      },
      now: () => Date.now(),
      setTimeout: (callback, ms) => setTimeout(callback, ms),
    });
    mainLoad = recovery.load;
    mainWindowRef = mainWindow;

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

    recovery.load(startUrl);
    return mainWindow;
  }

  // The main window, not a quick capture window that may also be open.
  function focusMainWindow(): BrowserWindow | undefined {
    const window =
      mainWindowRef && !mainWindowRef.isDestroyed() ? mainWindowRef : undefined;
    if (window) showWindow(window);
    return window;
  }

  // Shows the main window (creating it when needed) and loads a page in it. Used by deep links
  // and Settings, which are explicit requests to go to a page.
  function openInApp(target?: string): void {
    const existing = focusMainWindow();
    if (!existing) {
      createWindow(target);
      return;
    }
    if (target) mainLoad?.(target);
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

  function openQuickCaptureWindow(url: string): void {
    captureUrl = url;
    if (captureState && !captureState.window.isDestroyed()) {
      showWindow(captureState.window);
      captureState.load(url);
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
    captureWindow.once('ready-to-show', () => captureWindow.show());
    const recovery = attachLoadRecovery(captureWindow.webContents, {
      appUrl: appUrl.href,
      retryUrl: () => captureUrl,
      isDark: () => nativeTheme.shouldUseDarkColors,
      showWindow: () => {
        if (!captureWindow.isDestroyed()) captureWindow.show();
      },
      now: () => Date.now(),
      setTimeout: (callback, ms) => setTimeout(callback, ms),
    });
    captureWindow.on('closed', () => {
      if (captureState?.window === captureWindow) captureState = undefined;
    });
    captureState = { window: captureWindow, load: recovery.load };
    recovery.load(url);
  }

  function openDeepLink(link: DeepLink | null): void {
    if (!link) return;
    if (BrowserWindow.getAllWindows().length === 0) {
      // No window yet: the first page load picks the link up.
      pendingLink = link;
      return;
    }
    if (link.type === 'auth') {
      void browserSignIn.handleAuthCode(link.code);
      focusMainWindow();
      return;
    }
    openInApp(new URL(link.path, appUrl.origin).href);
  }

  // Global shortcut, tray and File menu: open the share page with whatever link or text is on the
  // clipboard, in a separate quick capture window. The clipboard read is asynchronous in Electron 45.
  function quickCapture(): void {
    void clipboard
      .readText()
      .then((text) =>
        openQuickCaptureWindow(buildQuickCaptureUrl(appUrl.origin, text)),
      )
      .catch((error: Error) => {
        console.error('Could not read the clipboard:', error.message);
      });
  }

  // Held at this level so the tray icon is not garbage collected while the app runs.
  let _tray: TrayLike | undefined;

  void app.whenReady().then(() => {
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
          onOpenSettings: () =>
            openInApp(new URL('/settings', appUrl.origin).href),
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

    createWindow();

    // The tray is the way back to the app on Windows and Linux, and on macOS when the window is hidden.
    // If it cannot be created, closing the window quits instead (see background.ts).
    try {
      _tray = createTray({
        Tray,
        Menu,
        nativeImage,
        iconPath: getAppIcon(),
        platform: process.platform,
        quickCaptureAccelerator: QUICK_CAPTURE_ACCELERATOR,
        onOpen: () => openMainWindow(),
        onQuickCapture: quickCapture,
        onOpenLibrary: () =>
          openMainWindow(new URL('/library', appUrl.origin).href),
        onQuit: () => app.quit(),
      });
      trayReady = true;
    } catch (error) {
      console.error(
        'Could not create the tray icon:',
        error instanceof Error ? error.message : String(error),
      );
    }

    const shortcut = registerQuickCaptureShortcut({
      globalShortcut,
      onTrigger: quickCapture,
    });
    if (!shortcut.registered) {
      console.warn('The quick capture shortcut is used by another app.');
    }
    app.on('will-quit', () => shortcut.unregister());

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
  });

  // The app keeps running in the tray when its window closes (see background.ts), so this
  // listener exists only to stop Electron quitting on its own when no window is left.
  app.on('window-all-closed', () => {});
}
