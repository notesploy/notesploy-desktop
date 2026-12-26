# Notesploy Desktop

Notesploy Desktop is an Electron shell for the live Notesploy web app at
https://app.notesploy.com. It adds a native window, menus, a tray icon, quick
capture, deep links, downloads, and automatic updates around the web app, and it
keeps working when the connection does not.

## Features

- Native window with a title bar that matches the app theme. The window size
  and position are remembered between launches.
- Application menu (File, Edit, View; macOS adds the app and Help menus). On
  Windows and Linux the menu bar stays hidden, and its shortcuts still work.
- Right-click menu with open link, copy link, copy image, spelling suggestions,
  and add to dictionary. Inspect element is available in development builds.
- Print from the File menu (`CmdOrCtrl+P`).
- Opens from a copy on this computer, on the page it was left on, and reads the
  latest data right after. See [Working offline](#working-offline).
- Reading, editing and quick capture without a connection. Changes are sent when
  Notesploy can be reached again.
- Offline screen with automatic retries when there is no copy to show, and a
  reload of the current page after a crash.
- Back and forward (keyboard, mouse buttons on Windows and Linux, and swipe on
  macOS), find in page (`CmdOrCtrl+F`), Settings (`CmdOrCtrl+,`), and zoom with
  Ctrl and the wheel on Windows and Linux.
- Links to your own notes and pages open in the app instead of the browser.
- A question before leaving a page with text that is not saved yet.
- Tray icon. Closing the window hides it and Notesploy keeps running. Quit from
  the tray menu (Windows and Linux) or the Notesploy menu (macOS) to close it. The tray menu opens the app,
  saves the copied link, and opens Library.
- Quick capture with `CommandOrControl+Alt+Shift+N`. It opens a small quick capture window with the
  link or text on the clipboard. The same action is in the File menu and tray.
  The tray menu has other keys to choose from, or turns the shortcut off, and
  Notesploy says so when another app already uses it.
- Deep links with the `notesploy-desktop://` scheme. `notesploy-desktop://open`
  opens an in-app page. `notesploy-desktop://auth` completes Google and Apple
  sign-in that started in the app (see Preload API).
- Downloads with a Save As dialog that starts in Downloads, and a notification
  when the download completes.
- Automatic updates on Windows and macOS from GitHub Releases, and a notice of
  new versions that have to be installed by hand.

## Working offline

After sign-in, the shell keeps an encrypted copy of the account in the user data
folder: the web app's own files, the main pages, the 200 newest notes, up to 60
older notes opened on this computer, and their images. It is brought up to date
about every ten minutes (every hour while the window is hidden), when the window
gets the focus, and after changes.

- **Online**, the page talks to Notesploy directly. The copy is only used for the
  moment the app opens.
- **When a request fails**, the shell answers the page from the copy instead
  (`session.protocol.handle` under the app's own origin) until Notesploy itself
  answers again. A small note at the top of the window says so. A request that is
  only slow is not enough: the shell first asks Notesploy whether it is there.
- **Note edits and captures** made meanwhile go to an outbox on disk and are sent
  in order later. An edit never replaces a version it was not based on: if the
  note changed somewhere else, both versions are kept and the user decides. A save
  the server refuses for its revision goes there too, because only the outbox can
  tell the user's own last save from somebody else's.
  Captures carry an idempotency key, so they are saved once.
- **A note that is open in the editor** stays on the version the editor shows
  when the page reads a newer one from somebody else (`open-notes.ts`). Its next
  save then leads to the same question instead of replacing that version unseen.
- **Other changes** (tags, pins, collections, settings) need a connection. The
  page says so and stays as it is.
- **Offline copy…** in the tray menu, on macOS also in the File menu
  (`CmdOrCtrl+Shift+O`), shows what is kept, updates it, or turns it off and
  deletes it.

What is not in the copy: older notes that were not opened here, search, Ask,
audio and video, and flashcard reviews.

The code is in `src/offline/`. `offline-mode.ts` ties the parts together and is
the place to start reading. The copy depends on how the web app loads its data
(React Router's single-fetch format). If that changes, the shell stores nothing it
does not understand and the app works as it does without a copy.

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
- Auto-updates leave out prereleases. For those, and for every new version on
  macOS and Linux, the app shows one notification and an item in the tray menu
  that opens the release page. It asks `https://api.github.com` for the public
  list of releases 30 seconds after the start and then every six hours. Someone
  on a finished version is not told about prereleases. The code is in
  `src/update-notice.ts`. Once macOS builds are signed, take macOS out of it.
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

The preload also does three things that need no change in the web app:

- It reports the page's light or dark theme, so the caption buttons and the next
  window match, and whether the network is up.
- It wraps `window.fetch` for the page's own data requests. A request that fails
  because of the connection is made once more after the shell has switched to the
  offline copy. Requests to other sites and uploads are left alone.
- It shows the web app's notifications (`showNotification`), which Electron does
  not do for service workers.

Their channels are internal to the preload, and the main process checks the
sender of every message. No other IPC, Node API, or Electron module is exposed.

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
- The offline copy and the outbox are encrypted with AES-256-GCM. Their keys are
  protected by the operating system (`safeStorage`). Where it offers no real
  protection, as on Linux without a keyring, nothing is stored.
- The offline copy belongs to one account. It is deleted on sign-out and when
  another account signs in, and is not shown when the server has not confirmed
  the account for 30 days. Changes that were not sent yet stay encrypted, and are
  only shown to and sent for the account that made them.
- If the operating system can no longer open the key of the outbox at two starts in
  a row, its folder is renamed, not deleted, and the user is told where it is.
- The offline copy answers only requests that Notesploy's own pages make to the
  app origin. The session cookie itself is never stored in it, only a hash.
- The window state, last page (its path only), theme, tray hint, quick capture
  shortcut and last announced version live in the user data folder and are read
  and written by the main process only.
- Clipboard text is read in the main process for quick capture and sent to the
  app only as a share URL or text in the app origin.
- Auto-updates run in the main process only. The renderer cannot start or
  control them. Update checks connect to `update.electronjs.org`, GitHub
  Releases and `api.github.com` only, without cookies or account data. What
  GitHub answers never decides which address the app opens.
- DevTools are off by default and disabled in packaged builds.
- Packaged builds keep ASAR integrity checks, ASAR-only loading, and cookie
  encryption enabled. The fuses disable RunAsNode, Node environment and CLI
  debug options, and extra privileges for the file protocol.
