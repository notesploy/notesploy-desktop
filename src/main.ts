import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeTheme,
  session,
  shell,
  type Session,
} from 'electron';
import dns from 'node:dns';
import path from 'node:path';
import started from 'electron-squirrel-startup';
import {
  fetchPublicSource,
  SOURCE_USER_AGENT,
  type SourceFetchResult,
} from './fetch-source';
import { isAllowedOrigin, isSafeExternalUrl } from './security';

if (started) {
  // Handle creating/removing shortcuts on Windows when installing/uninstalling.
  app.quit();
} else {
  app.enableSandbox();
  runDesktopApp();
}

function runDesktopApp() {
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

  function openExternal(url: string) {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(new URL(url).href).catch((error: Error) => {
        console.error('Failed to open external URL:', error.message);
      });
    }
  }

  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault());

    const guardNavigation = (event: {
      url: string;
      preventDefault(): void;
    }) => {
      if (!isAllowedOrigin(event.url, appUrl.origin)) {
        event.preventDefault();
        openExternal(event.url);
      }
    };

    contents.on('will-navigate', guardNavigation);
    contents.on('will-redirect', guardNavigation);
    contents.setWindowOpenHandler(({ url }) => {
      openExternal(url);
      return { action: 'deny' };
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
    (event, url: unknown, kind: unknown): Promise<SourceFetchResult> => {
      const notAllowed: SourceFetchResult = { ok: false, error: 'NOT_ALLOWED' };
      if (!isAllowedOrigin(event.senderFrame?.url ?? '', appUrl.origin)) {
        return Promise.resolve(notAllowed);
      }
      if (typeof url !== 'string' || (kind !== 'page' && kind !== 'pdf')) {
        return Promise.resolve(notAllowed);
      }
      const fetchSession = getSourceFetchSession();
      return fetchPublicSource(url, kind, {
        fetch: (target, init) => fetchSession.fetch(target, init),
        lookup: (hostname) => dns.promises.lookup(hostname, { all: true }),
      });
    },
  );

  function createWindow() {
    const mainWindow = new BrowserWindow({
      title: 'Notesploy',
      width: 1280,
      height: 800,
      minWidth: 900,
      minHeight: 600,
      show: false,
      titleBarStyle: 'hidden',
      titleBarOverlay: isMac
        ? true
        : overlayFor(nativeTheme.shouldUseDarkColors),
      ...(isMac
        ? { trafficLightPosition: { x: 14, y: 13 } }
        : { icon: getAppIcon() }),
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        devTools: !app.isPackaged,
      },
    });

    mainWindow.on('page-title-updated', (event) => event.preventDefault());
    mainWindow.once('ready-to-show', () => mainWindow.show());

    if (!app.isPackaged) {
      mainWindow.webContents.once('did-navigate', (_event, url, status) => {
        console.info(
          `Notesploy navigation: HTTP ${status} ${new URL(url).origin}`,
        );
      });
    }

    void mainWindow.loadURL(appUrl.href).catch((error: Error) => {
      console.error('Failed to load Notesploy:', error.message);
    });
  }

  void app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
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

    createWindow();

    // On OS X it's common to re-create a window when the dock icon is clicked.
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });

  // On macOS an app stays active after its last window closes.
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
