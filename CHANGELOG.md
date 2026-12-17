# Changelog

## Unreleased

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
