# Notesploy Desktop

Notesploy Desktop is an Electron shell for the live Notesploy web app at
https://app.notesploy.com.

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
Packaged builds always load the live app.

Run `npm test` to check the URL policies and `npm run package` to package the
desktop app for the current platform. Forge writes the package to `out/`.

## Security model

- The app enables sandboxing before Electron is ready. The window uses context
  isolation and web security, with Node integration, insecure content, and
  webviews disabled.
- The shell confines top-level navigations and redirects to the exact app
  origin. It blocks webview attachment and popup windows. Blocked navigations,
  redirects, and popup targets are handed to the operating system only for valid
  HTTPS and mailto URLs.
- The default session grants only clipboard-sanitized-write, notifications, and
  fullscreen permissions, and only to the app origin.
- The preload exposes only `window.notesployDesktop.isDesktop` and
  `window.notesployDesktop.platform`. DevTools are off by default and disabled
  in packaged builds.
- Packaged builds keep ASAR integrity checks, ASAR-only loading, and cookie
  encryption enabled. The fuses disable RunAsNode, Node environment and CLI
  debug options, and extra privileges for the file protocol.
