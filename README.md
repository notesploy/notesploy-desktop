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
  Help > Keyboard shortcuts in the tray menu lists them. `F5` and `Ctrl+F5`
  reload on Windows and Linux, and `Ctrl+Q` quits on Linux.
- Right-click menu with open link, open link in new window, copy link, copy
  image, paste as plain text, spelling suggestions, add to dictionary and, on
  Windows and Linux, the spelling languages. Inspect element is available in
  development builds.
- Print from the File menu (`CmdOrCtrl+P`).
- Opens from a copy on this computer, on the page it was left on, and reads the
  latest data right after. See [Working offline](#working-offline).
- Reading, editing and quick capture without a connection. Changes are sent when
  Notesploy can be reached again.
- A screen that says whether the network or Notesploy is the problem, and when the
  next try is, when there is no copy to show. A slow start shows that Notesploy is
  opening, the current page is loaded again after a crash, and a page that hangs
  can be reloaded.
- Back and forward (keyboard, mouse buttons on Windows and Linux, and swipe on
  macOS), find in page (`CmdOrCtrl+F`, next and previous with `F3` and `Shift+F3`
  or `CmdOrCtrl+G` and `CmdOrCtrl+Shift+G`) with a search through all notes when a
  list does not have the text, Settings (`CmdOrCtrl+,`), and zoom with the keys or,
  on Windows and Linux, Ctrl and the wheel. A small bubble shows the level.
- Links to your own notes and pages open in the app instead of the browser. "Open
  link in new window", Ctrl+click (Cmd+click on macOS) and links that ask for a
  new tab open a second Notesploy window beside the first, at most eight. It
  closes for real and is not reopened at the next start. Deep links, Settings and
  notifications use the main window.
- Text that is not saved yet is saved before a page is left, a window closes, the
  app quits or an update restarts it, for at most four seconds. Notesploy asks
  only when it could not be saved.
- A click on a notification opens the note it is about.
- Tray icon. Closing the window hides it and Notesploy keeps running, unless you
  turn off "Keep running when the window is closed" in the tray menu. On Linux
  desktops without a tray, closing the window quits. Quit from the tray menu
  (Windows and Linux) or the Notesploy menu (macOS). The tray menu also has quick
  capture and its shortcut, the Library, the offline copy, Settings, and Help with
  the version, updates, keyboard shortcuts and feedback. Changes that need a
  decision and new versions appear at its top.
- Quick capture with `CommandOrControl+Alt+Shift+N`. It opens a small form with the
  link or text on the clipboard, online and offline. Enter saves a link,
  Ctrl+Enter (Cmd+Enter on macOS) saves text, and Esc closes it. It says whether it
  was saved and closes by itself. The same action is in the File menu and tray.
  The tray menu has other keys to choose from, lets you press your own, or turns
  the shortcut off, and Notesploy says so when another app already uses it. Inside
  Notesploy, `CmdOrCtrl+N` does the same.
- Opening at sign-in, hidden in the tray, so quick capture is ready after a
  restart. Off by default, in the tray menu and in Settings, and offered once after
  the third quick capture. Not in Microsoft Store installs.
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
  answers again. A small note at the top of the window says so, and whether it is
  the network or Notesploy that does not answer. A request that is only slow is not
  enough: the shell first asks Notesploy whether it is there. A note that is being
  opened is shown from the copy after three seconds, and read again when the server
  answers.
- **Note edits and captures** made meanwhile go to an outbox on disk and are sent
  in order later. An edit never replaces a version it was not based on: if the
  note changed somewhere else, both versions are kept and the user decides in a
  window that shows them side by side (`review-window.ts`). A version that is given
  up stays in the outbox for 30 days. A save the server refuses for its revision
  goes there too, because only the outbox can tell the user's own last save from
  somebody else's.
- **Quick capture** always goes through the outbox, also online, so it is on disk
  before anything is sent. Captures carry an idempotency key, so they are saved
  once. When the server refuses one while its window is open, it leaves the outbox
  and the form keeps the text.
- **A note that is open in the editor** stays on the version the editor shows
  when the page reads a newer one from somebody else (`open-notes.ts`). Its next
  save then leads to the same question instead of replacing that version unseen.
- **Two windows on the same note**: a save says which version it began with
  (`x-notesploy-from`, removed before anything goes to the network). If the other
  window has changed the note since, both texts are kept and the user decides.
- **Other changes** (tags, pins, collections, settings) need a connection. The
  page says so and stays as it is.
- **Offline copy…** in the tray menu, on macOS also in the File menu
  (`CmdOrCtrl+Shift+O`), shows what is kept, updates it, deletes it after a
  question, and leads to the versions of notes that were not kept.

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
  and download an update in the background. One notification says that it is
  ready, and "Restart to update" is at the top of the tray menu. Otherwise it is
  installed at the next start. Linux `.deb` and `.rpm`
  packages are updated by installing a newer package.
- Auto-updates leave out prereleases. For those, and for every new version on
  macOS and Linux, the app shows one notification and an item in the tray menu
  that downloads the installer for this computer, or opens the release page when
  the release has no file with the expected name. It asks `https://api.github.com` for the public
  list of releases 30 seconds after the start and then every six hours. Someone
  on a finished version is not told about prereleases. The code is in
  `src/updates.ts` and `src/update-notice.ts`. Once macOS builds are signed, take macOS out of it.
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
  readonly version: string; // for example '0.9.0-beta.1'
  readonly settings: DesktopSettingsBridge; // src/desktop-settings.ts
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
  onSignInProgress(listener: (state: 'signing-in') => void): () => void;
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
the pending sign-in. `onSignInProgress` calls back once the browser has done its
part, and returns a function that stops the calls. The app loads the next page
itself. The PKCE verifier and the session token stay in the main process and are
never sent to the page.

`settings` reads and changes the settings of this app for the Settings page:
`read()`, `set(change)`, `run(action)` and `onChange(listener)`. `read()` returns
null while the app is still starting. Names, values and actions come from fixed
lists. The preload checks them, and the main process checks the sender and
everything again. A value is null when this install cannot do it.

The preload also does some things that need no change in the web app:

- It reports the page's light or dark theme, so the caption buttons and the next
  window match, and whether the network is up.
- It wraps `window.fetch` for the page's own data requests. A request that fails
  because of the connection is made once more after the shell has switched to the
  offline copy. A note that takes longer than three seconds to open is shown from
  the copy, if it is there. Requests to other sites and uploads are left alone.
- It shows the web app's notifications (`showNotification`), which Electron does
  not do for service workers. With `data: { path }` a click opens that page.
- It draws the note about the connection and unsent changes. While that is shown,
  `<html>` has the attribute `data-desktop-status`, so the page can make room.
- It asks the main process before a sign-out is sent. If changes have not been sent
  yet, the user can stay signed in.
- It shows the zoom level for a moment after a change.
- It repeats a navigation of the page that had to wait until its text was saved.
- It drives the button and the countdown of the shell's own offline screen, which
  has no script.

Their channels are internal to the preload, and the main process checks the
sender of every message. No other IPC, Node API, or Electron module is exposed.

## Security model

- The app enables sandboxing before Electron is ready. The window uses context
  isolation and web security, with Node integration, insecure content, and
  webviews disabled.
- Top-level navigations and redirects stay on the exact app origin. Frames may
  only load the app origin or `about:blank`. Webview attachment and popup
  windows are blocked. A link to one of Notesploy's own pages that asks for a new
  window gets one made by the main process, with the same settings as the main
  window and no connection to the page that asked.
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
  fixed list (no encoded separators, dot segments, or fragments). Only a few query
  parameters are kept, such as `section` and `upgraded` for `/settings`. `auth`
  accepts only a 43-character code. Anything else is ignored.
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
  the account for 30 days. Changes that were not sent yet, and versions of
  notes that were not kept (for 30 days), stay encrypted. They are only shown to and
  sent for the account that made them.
- If the operating system can no longer open the key of the outbox at two starts in
  a row, its folder is renamed, not deleted, and the user is offered to open it.
- The windows for quick capture, for reviewing changes and for choosing shortcut
  keys show pages of the shell's own that run no script. Their preloads put texts in
  place as plain text, and the main process accepts messages only from those pages.
- The offline copy answers only requests that Notesploy's own pages make to the
  app origin. The session cookie itself is never stored in it, only a hash.
- The window state, last page (its path only), theme, zoom level, tray hint, quick
  capture shortcut and window size, last announced version, the choice to quit on
  close, and the number of quick captures until opening at sign-in was offered live
  in the user data folder and are read and written by the main process only.
- Clipboard text stays on this computer until you press Save. Quick capture reads
  it in the main process and shows it in a form of the shell's own. Only where
  nothing can be stored safely does it use the web app's share page, and then only
  a lone link goes into the address, never text.
- Updates run in the main process only. The Settings page can ask it to look for a
  new version, and to install or download the one it has found. It cannot choose a
  version or an address. Update checks connect to `update.electronjs.org`, GitHub
  Releases and `api.github.com` only, without cookies or account data. What
  GitHub answers never decides which address the app opens.
- DevTools are off by default and disabled in packaged builds.
- Packaged builds keep ASAR integrity checks, ASAR-only loading, and cookie
  encryption enabled. The fuses disable RunAsNode, Node environment and CLI
  debug options, and extra privileges for the file protocol.
