export interface OfflinePageOptions {
  // The Notesploy origin the page navigates back to. Must already be checked by the caller.
  appUrl: string;
  // Forces light or dark. Left out, the page follows the system color scheme.
  dark?: boolean;
  // How many offline pages came before this one in the same session (0 for the first).
  attempt?: number;
}

const TITLE_BAR_HEIGHT = 40;

// Encodes a value as a JavaScript string literal that cannot close a <script> element.
export function toScriptString(value: string): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

const STYLES = `
  :root { color-scheme: light dark; }
  html { --bg: #fafafa; --fg: #18181b; --muted: #52525b; --line: #e4e4e7; --button: #18181b; --button-fg: #fafafa; }
  html.dark { --bg: #09090b; --fg: #f4f4f5; --muted: #a1a1aa; --line: #27272a; --button: #f4f4f5; --button-fg: #18181b; }
  @media (prefers-color-scheme: dark) {
    html:not(.light) { --bg: #09090b; --fg: #f4f4f5; --muted: #a1a1aa; --line: #27272a; --button: #f4f4f5; --button-fg: #18181b; }
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body {
    background: var(--bg);
    color: var(--fg);
    font: 15px/1.5 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
    padding-top: ${TITLE_BAR_HEIGHT}px;
    display: flex;
    align-items: center;
    justify-content: center;
    -webkit-font-smoothing: antialiased;
  }
  .drag {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    height: ${TITLE_BAR_HEIGHT}px;
    -webkit-app-region: drag;
    app-region: drag;
  }
  main {
    width: min(420px, calc(100% - 48px));
    text-align: center;
  }
  h1 {
    font-size: 20px;
    font-weight: 600;
    margin: 0 0 8px;
  }
  p {
    color: var(--muted);
    margin: 0 0 24px;
  }
  button {
    font: inherit;
    font-weight: 500;
    border: 0;
    border-radius: 8px;
    padding: 9px 18px;
    background: var(--button);
    color: var(--button-fg);
    cursor: pointer;
    -webkit-app-region: no-drag;
  }
  button:focus-visible {
    outline: 2px solid var(--muted);
    outline-offset: 2px;
  }
`;

// Builds the page shown when Notesploy cannot be loaded. It is loaded as a data: URL, so it
// has no network resources, and its only script navigates back to the app origin.
export function renderOfflinePage({
  appUrl,
  dark,
  attempt = 0,
}: OfflinePageOptions): string {
  const themeClass =
    dark === undefined ? '' : dark ? ' class="dark"' : ' class="light"';
  const target = toScriptString(appUrl);
  // Each offline page schedules one retry. The caller passes how many times it has already been
  // shown, so the delay grows: 15 s, 30 s, 60 s, then 2 min. 'online' and the button retry at once.
  const delay = Math.min(15000 * 2 ** attempt, 120000);
  const script = `
    (function () {
      var appUrl = ${target};
      function goToApp() {
        window.location.href = appUrl;
      }
      document.getElementById('retry').addEventListener('click', goToApp);
      window.addEventListener('online', goToApp);
      setTimeout(goToApp, ${delay});
    })();
  `;
  return `<!DOCTYPE html>
<html lang="en"${themeClass}>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:">
  <meta name="referrer" content="no-referrer">
  <title>Notesploy</title>
  <style>${STYLES}</style>
</head>
<body>
  <div class="drag" aria-hidden="true"></div>
  <main>
    <h1>Notesploy can’t reach the internet right now</h1>
    <p>We’ll reconnect as soon as you’re back online.</p>
    <button type="button" id="retry">Try again</button>
  </main>
  <script>${script}</script>
</body>
</html>`;
}

// Address for loading the page into a window from the main process.
export function offlinePageUrl(options: OfflinePageOptions): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(renderOfflinePage(options))}`;
}
