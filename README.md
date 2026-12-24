# Notesploy Desktop

Notesploy Desktop is an Electron shell for the live Notesploy web app at
https://app.notesploy.com. It adds a native window, menus, a tray icon, quick
capture, deep links, downloads, and automatic updates around the web app.

## Features

- Native window with a title bar that matches the app theme. The window size
  and position are remembered between launches.
- Application menu (File, Edit, View; macOS adds the app and Help menus). On
  Windows and Linux the menu bar stays hidden, and its shortcuts still work.
- Right-click menu with open link, copy link, copy image, spelling suggestions,
  and add to dictionary. Inspect element is available in development builds.
- Print from the File menu (`CmdOrCtrl+P`).
- Offline screen with automatic retries when the app cannot be reached, and
  recovery when the page stops responding.
- Tray icon. Closing the window hides it and Notesploy keeps running. Quit from
  the tray menu (Windows and Linux) or the Notesploy menu (macOS) to close it. The tray menu opens the app,
  saves the copied link, and opens Library.
- Quick capture with `CommandOrControl+Alt+Shift+N`. It opens a small quick capture window with the
  link or text on the clipboard. The same action is in the File menu and tray.
- Deep links with the `notesploy-desktop://` scheme. `notesploy-desktop://open`
  opens an in-app page. `notesploy-desktop://auth` completes Google and Apple
  sign-in that started in the app (see Preload API).
- Downloads with a Save As dialog that starts in Downloads, and a notification
  when the download completes.
- Automatic updates on Windows and macOS from GitHub Releases.

## Development

Run `npm ci` to install dependencies and `npm start` to launch the shell.

Set `NOTESPLOY_APP_URL` to use a different HTTP or HTTPS app URL during
development. For example, in PowerShell:

```powershell
$env:NOTESPLOY_APP_URL = 'http://localhost:5173'
npm start
Remove-Item Env:NOTESPLOY_APP_URL
```

You can also use a staging URL such as `https://staging.app.notesploy.com`.
Packaged builds always load the live app. Auto-updates are never checked in
development runs.

Run `npm test` for the unit tests, `npm run typecheck` and `npm run lint`. Run
`npm run package` to package the desktop app for the current platform. Forge
writes the package to `out/`. `npm run make` creates installers. `npm run
publish` uploads them to a draft GitHub Release and is meant for CI. See
[RELEASE.md](RELEASE.md).

## Releases and updates

- Installers and update files are published to public GitHub Releases of
  `notesploy/notesploy-desktop`. Changes are listed in
  [CHANGELOG.md](CHANGELOG.md).
- Windows and macOS builds check `https://update.electronjs.org` once an hour
  and ask before restarting to apply an update. Linux `.deb` and `.rpm`
  packages are updated by installing a newer package.
- Installers on GitHub are unsigned during the beta. The Microsoft Store package
  is signed by Microsoft and updated by the Store; see [RELEASE.md](RELEASE.md).
  macOS auto-updates work once the app is signed and notarized.

## Preload API

The page sees one object, `window.notesployDesktop`, and nothing else from the
shell. Its exact shape:

```ts
interface NotesployDesktop {
  readonly isDesktop: true;
  readonly platform: NodeJS.Platform; // 'win32' | 'darwin' | 'linux' | ...
  fetchPublicSource(
    url: string,
    kind: 'page' | 'pdf',
  ): Promise<SourceFetchResult>;
  startBrowserSignIn(
    provider: 'google' | 'apple',
  ): Promise<
    { ok: true } | { ok: false; error: 'NOT_ALLOWED' | 'BUSY' | 'UNAVAILABLE' }
  >;
  cancelBrowserSignIn(): void;
}
```

`fetchPublicSource` returns `{ ok: false, error: 'NOT_ALLOWED' }` for bad
arguments without calling the main process. Otherwise the main process checks
the sender origin, the source allowlist, and private-address rules again.

`startBrowserSignIn` opens Google or Apple sign-in in the system browser and
waits for the `notesploy-desktop://auth` link that the browser returns. Only one
sign-in is pending at a time, a new start replaces it, and it expires after ten
minutes. The main process also checks the sender origin. It returns
`UNAVAILABLE` when the app origin is not https. `cancelBrowserSignIn` abandons
the pending sign-in. The PKCE verifier and the session token stay in the main
process and are never sent to the page.

The preload also reports the page's light or dark theme to the main process so
the caption buttons stay legible. That channel is internal to the preload and is
not exposed to the page. No other IPC, Node API, or Electron module is exposed.

## Security model

- The app enables sandboxing before Electron is ready. The window uses context
  isolation and web security, with Node integration, insecure content, and
  webviews disabled.
- Top-level navigations and redirects stay on the exact app origin. Frames may
  only load the app origin or `about:blank`. Webview attachment and popup
  windows are blocked.
- Links that leave the app open in the default browser or mail client. Only
  `https:`, plain `http:` without credentials, and `mailto:` are opened, through
  `shell.openExternal`.
- On the OAuth consent page (`/oauth/consent`) only, the browser may follow the
  client's redirect: `https:` to any host, `http:` to `127.0.0.1`, `localhost`,
  or `[::1]` only (RFC 8252 loopback), or a private-use app scheme such as
  `cursor://`. Schemes that run script, read files, or open OS handlers are
  refused. The redirect opens in the browser, never in the window.
- Downloads are accepted only from the app origin, or from `blob:` and `data:`
  URLs created by the app page. Other downloads are cancelled.
- Deep links are parsed strictly. `open` accepts only an in-app path from a
  fixed list (no encoded separators, dot segments, or fragments). `auth` accepts
  only a 43-character code. Anything else is ignored.
- Only one copy of the app runs. A second launch passes its link to the first
  copy and exits.
- The protocol `notesploy-desktop://` is registered with the OS and handled by
  the running copy only.
- The default session grants only clipboard-sanitized-write, notifications, and
  fullscreen permissions, and only to the app origin.
- The window state file and tray hint live in the user data folder and are read
  and written by the main process only.
- Clipboard text is read in the main process for quick capture and sent to the
  app only as a share URL or text in the app origin.
- Auto-updates run in the main process only. The renderer cannot start or
  control them. Update checks connect to `update.electronjs.org` and GitHub
  Releases only.
- DevTools are off by default and disabled in packaged builds.
- Packaged builds keep ASAR integrity checks, ASAR-only loading, and cookie
  encryption enabled. The fuses disable RunAsNode, Node environment and CLI
  debug options, and extra privileges for the file protocol.
