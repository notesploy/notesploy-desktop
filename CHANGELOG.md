# Changelog

## Unreleased

## 0.9.0-beta.1 (beta)

The first beta. Quick capture, two versions of a note, and everything around
closing, quitting and updating work the way you would expect. Builds are still
unsigned, so Windows and macOS may show a warning the first time you open the app.

### Quick capture

- Opens at once as a small form with what you copied, online and offline. Enter
  saves a link, Ctrl+Enter (Cmd+Enter on a Mac) saves text, Esc closes it.
- Says that it is saved and closes by itself. **Open** shows the new note.
- What you copied stays on your computer until you press Save, and long texts are
  saved in full. Before, only the first part was saved when you were online.
- Pressing the shortcut again never replaces what you typed, and closing with
  unsaved text asks first. If something cannot be saved, it says why and keeps
  your text.
- Choose your own keys with **Other keys…** in the tray menu. Ctrl+N (Cmd+N on a
  Mac) opens it inside Notesploy.

### Notes and unsent changes

- When a note was changed in two places, a window shows both versions in full with
  the differences marked. Keep yours, the other one, or both. A version you don't
  keep can still be copied for 30 days, under **Offline copy…**.
- Notesploy saves your last words by itself when you quit, close, reload, update or
  go to another page. It asks only when they could not be saved.
- Notesploy says whether you are offline or it cannot be reached, when it tries
  again, and when all waiting changes are saved. A click on that note lets you try
  at once.
- Notesploy asks before you sign out while changes have not been sent, and tells
  you when a saved link or a note needs your attention.
- Deleting the offline copy asks first, and is not offered while you are offline.

### The app

- Open a note in a window of its own: right-click a link, or hold Ctrl (Cmd on a
  Mac) and click it.
- When an update is ready you get one notification, and **Restart to update** at
  the top of the tray menu. A version that you install yourself downloads the right
  file with one click.
- The tray menu has Settings, the version, Check for updates, the keyboard
  shortcuts and Send feedback. Its **Library** item now opens the Library.
- You decide whether Notesploy opens when you sign in to your computer, and whether
  it keeps running when you close its window.
- The zoom level is shown when you change it, and F3 finds the next match. When a
  list does not have what you look for, **Search all notes** looks everywhere.
- A slow start shows "Opening Notesploy…", and a page that hangs can be reloaded or
  closed.
- After you sign in or pay in the browser, the app goes on by itself.

### Fixed

- On Linux desktops without a tray, closing the window hid Notesploy for good.
- The window could open outside the screen after a display was unplugged.
- A page that kept crashing blamed your connection.
- A sign-in link that was too old did nothing.

## 0.9.0-alpha.4 (alpha)

Notesploy tells you about new versions, and the offline copy is ready sooner.
Builds are still unsigned, so Windows and macOS may show a warning the first time
you open the app. There is no published alpha.3; its change is part of this
version.

### Added

- Notesploy tells you once when there is a new version to install by hand, such
  as the next alpha, and keeps a link to it in the tray menu.
- **Quick capture shortcut** in the tray menu: choose other keys, or turn the
  shortcut off.

### Changed

- The first download of the offline copy, and the one after an update of the web
  app, fetches up to 12 files at a time instead of 3.

### Fixed

- When another app already uses the quick capture shortcut, Notesploy now says so.

## 0.9.0-alpha.2 (alpha)

Notesploy opens right away and keeps working without a connection. Builds are
still unsigned, so Windows and macOS may show a warning the first time you open
the app.

### Added

- Notesploy works without a connection. Your recent notes, collections and images
  are kept in an encrypted copy on this computer. You can read and edit notes and
  use quick capture offline, and changes are sent when you are back online.
- If a note you edited offline was also changed somewhere else, Notesploy keeps
  both versions and asks which one to use.
- **Offline copy…** in the tray menu (on macOS also in the File menu), or
  Ctrl/Cmd+Shift+O, shows what is kept, updates it, or turns it off.
- Find in page, back and forward, and zoom with Ctrl and the mouse wheel.

### Changed

- The app opens right away from the copy on this computer, on the page you left.
- Links to save something open in the quick capture window, which also works
  offline.
- Links to your own notes, Settings and deep links open inside the running app
  instead of the browser or a full reload.
- Notesploy asks before you leave a page with text that is not saved yet.

### Fixed

- Text typed while the connection dropped is no longer lost.
- A note that is changed on another device while it is open here is no longer
  replaced by the next edit. Notesploy asks which version to use.
- An error page from a proxy or a firewall no longer takes the place of the app.
- Quitting with unsaved text no longer does nothing without saying why.
- "Your notes are ready" notifications now appear.
- The offline screen could replace a working page after 30 seconds.
- Windows no longer start as a white rectangle in the dark theme.

## 0.9.0-alpha.1 (alpha)

First public alpha release of Notesploy Desktop. Builds are unsigned for now,
so Windows and macOS may show a warning the first time you open the app.

### Added

- Google and Apple sign-in in the browser now finishes in the desktop app. The
  app receives the `notesploy-desktop://auth` link, exchanges it for a session,
  and signs the window in. Sign-in that does not finish returns to the login
  page with a retry message.
- `window.notesployDesktop.startBrowserSignIn` and
  `window.notesployDesktop.cancelBrowserSignIn` for the web app.

### Changed

- Links that open from the app now include plain `http://` addresses, in
  addition to `https://` and `mailto:`. Links with a username or password in
  them are still refused.
- Quick capture now sanitizes only the prefix within the share limit, avoiding
  redundant regex scans on very large clipboards.
- Source fetching now checks the `%PDF` magic bytes while streaming when
  `Content-Type` does not declare PDF, cancelling non-PDF responses early.

## 0.9.0 (beta)

First public beta of Notesploy Desktop. Builds are unsigned for now, so
Windows and macOS may show a warning the first time you open the app.

### Added

- Application menu.
- Context menu with spellcheck.
- Offline screen and crash recovery.
- Window size is remembered between launches.
- Tray icon. Notesploy keeps running in the background when the window closes.
- Quick capture with `CommandOrControl+Alt+Shift+N`, in its own window so the
  page you are on keeps its text.
- Deep links with the `notesploy-desktop://` scheme.
- Downloads with a Save As dialog.
- Automatic updates on Windows and macOS from GitHub Releases. Linux packages
  are updated by installing a newer package.
- Google and Apple sign-in opens in your browser.

### Notes

- Each beta is published as a draft GitHub Release and checked before it is
  shared.
