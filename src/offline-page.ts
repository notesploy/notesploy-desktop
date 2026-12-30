import { inTime } from './connection-words';
import { PAGE_FONT, PAGE_THEME } from './page-theme';

// The page shown when Notesploy cannot be loaded and there is no copy to show in its place. Like
// the quick capture form it is a data: page: its controls are driven by the preload, and it runs
// no script. It stays while a try goes on, so nothing blinks and the focus stays where it is.

export const OFFLINE_RETRY_CHANNEL = 'notesploy:offline-retry';

/** Whose fault it is, as far as this computer can tell. */
export type OfflineProblem =
  // The system says that there is no network.
  | 'offline'
  // There is a network, but no answer.
  | 'unreachable'
  // Notesploy's own address answered with a server error, so the network works.
  | 'server'
  // The page itself stopped working, several times in a row.
  | 'crash';

/** 'opening' when Notesploy has answered and is being loaded now. */
export type RetryAnswer = 'opening' | Exclude<OfflineProblem, 'crash'>;

const TEXTS: Record<OfflineProblem, { title: string; detail: string }> = {
  offline: {
    title: 'You’re offline',
    detail: 'Notesploy opens by itself when your connection is back.',
  },
  unreachable: {
    title: 'Can’t reach Notesploy',
    detail:
      'Notesploy may be having a problem, or this network may want you to sign in first. We’ll keep trying.',
  },
  server: {
    title: 'Can’t reach Notesploy',
    detail:
      'Your internet works. Notesploy is having a problem, and we’ll keep trying.',
  },
  crash: {
    title: 'This page stopped working',
    detail:
      'It stopped several times in a row, so we closed it. Your saved notes are safe.',
  },
};

export interface OfflinePageOptions {
  /** Where the page goes by itself if the shell does not answer it. Checked by the caller. */
  appUrl: string;
  dark: boolean;
  problem: OfflineProblem;
  /** How many tries have already led back to this page (0 for the first view). */
  attempt?: number;
  /** What the button says. */
  button?: string;
}

/** 15 s, 30 s, 60 s, then every 2 minutes. */
export const retryDelay = (attempt: number): number =>
  Math.min(15_000 * 2 ** attempt, 120_000);

export const TITLE_BAR_HEIGHT = 40;

export const LOGO = `<svg class="logo" viewBox="0 0 32 32" aria-hidden="true"><path d="M4.179 18.005 C3.353 18.005 3 17.643 3 16.794 L3 14.27 C3 13.421 3.353 13.059 4.179 13.059 L15.943 13.059 L18.889 15.513 L15.942 18.005 Z"/><path d="M10.414 27.273 C7.731 27.273 6.534 26.176 6.534 23.715 L6.534 19.916 L11.448 19.916 L11.448 22.359 L24.166 22.359 L24.166 9.593 L14.169 9.593 L14.169 4.727 L25.442 4.727 C27.869 4.727 29 5.858 29 8.285 L29 23.715 C29 26.142 27.869 27.273 25.442 27.273 Z"/></svg>`;

/** Shared with the opening screen, so the one turns into the other without a jump. */
export const MESSAGE_STYLES = `
  ${PAGE_THEME}
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body {
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--bg);
    color: var(--fg);
    font: 15px/1.5 ${PAGE_FONT};
    -webkit-font-smoothing: antialiased;
    user-select: none;
    cursor: default;
  }
  main { width: min(420px, calc(100% - 48px)); text-align: center; }
  .logo { display: block; width: 44px; height: 44px; margin: 0 auto 20px; fill: var(--accent); }
  h1 { margin: 0 0 8px; font-size: 20px; font-weight: 600; line-height: 1.3; }
  p { margin: 0; color: var(--muted); text-wrap: balance; }
  .spinner {
    width: 14px;
    height: 14px;
    border: 2px solid currentColor;
    border-right-color: transparent;
    border-radius: 50%;
    animation: turn 0.8s linear infinite;
  }
  @keyframes turn { to { transform: rotate(1turn); } }
  @media (prefers-reduced-motion: reduce) { .spinner { animation-duration: 4s; } }
`;

const STYLES = `
  ${MESSAGE_STYLES}
  body { padding-top: ${TITLE_BAR_HEIGHT}px; }
  .drag { position: fixed; inset: 0 0 auto; height: ${TITLE_BAR_HEIGHT}px; app-region: drag; }
  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-width: 132px;
    margin: 24px 0 12px;
    padding: 9px 18px;
    border: 0;
    border-radius: 10px;
    background: var(--accent);
    color: var(--accent-fg);
    font: inherit;
    font-weight: 500;
    cursor: pointer;
  }
  button:hover { background: var(--accent-hover); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  button .spinner { display: none; }
  button[aria-disabled] { opacity: 0.75; cursor: default; }
  button[aria-disabled] .spinner { display: block; }
  /* It keeps its line while it is empty, so nothing moves. */
  #next { min-height: 23px; font-size: 13px; font-variant-numeric: tabular-nums; }
  .unseen { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
`;

const escapeHtml = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

export function renderOfflinePage({
  appUrl,
  dark,
  problem,
  attempt = 0,
  button = 'Try again',
}: OfflinePageOptions): string {
  const { title, detail } = TEXTS[problem];
  return `<!DOCTYPE html>
<html lang="en"${dark ? ' class="dark"' : ''}>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <meta name="referrer" content="no-referrer">
  <title>Notesploy</title>
  <style>${STYLES}</style>
</head>
<body>
  <div class="drag" aria-hidden="true"></div>
  <main id="notesploy-offline" data-problem="${problem}" data-attempt="${attempt}" data-app-url="${escapeHtml(appUrl)}">
    ${LOGO}
    <h1 id="title">${title}</h1>
    <p id="detail">${detail}</p>
    <button type="button" id="retry" autofocus><span class="spinner" aria-hidden="true"></span><span id="label">${escapeHtml(button)}</span></button>
    <p id="next"></p>
    <div id="status" class="unseen" role="status"></div>
  </main>
</body>
</html>`;
}

/** Address for loading the page into a window from the main process. */
export function offlinePageUrl(options: OfflinePageOptions): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(renderOfflinePage(options))}`;
}

// A try can be over at once. It must still be seen that there was one.
export const TRYING_SHOWN_MS = 700;
// The shell brings this page back when Notesploy answers but its page never comes. Should even
// that not happen, the page goes on by itself.
export const OPENING_LIMIT_MS = 45_000;

export interface OfflinePageDeps {
  /** Has the shell try again. Resolves to undefined when it does not know this page. */
  retry(): Promise<RetryAnswer | undefined>;
}

/** Drives the page. Runs in the preload, and only on this page. */
export function connectOfflinePage({ retry }: OfflinePageDeps): void {
  if (window.location.protocol !== 'data:') return;
  const page = document.getElementById('notesploy-offline');
  const title = document.getElementById('title');
  const detail = document.getElementById('detail');
  const button = document.getElementById('retry');
  const label = document.getElementById('label');
  const next = document.getElementById('next');
  const status = document.getElementById('status');
  if (!page || !title || !detail || !button || !label || !next || !status) {
    return;
  }

  const buttonText = label.textContent;
  // After a crash, opening the same page again by itself would only crash it again.
  const waitsForConnection = page.dataset.problem !== 'crash';
  let attempt = Number(page.dataset.attempt) || 0;
  let hasTried = attempt > 0;
  let isOffline = page.dataset.problem === 'offline';
  let trying = false;
  // The network came back during a try that was sent into the dead one.
  let tryAgain = false;
  let nextTryAt = 0;
  let ticker: ReturnType<typeof setInterval> | undefined;
  let giveUp: ReturnType<typeof setTimeout> | undefined;

  function show(problem: OfflineProblem): void {
    isOffline = problem === 'offline';
    title!.textContent = TEXTS[problem].title;
    detail!.textContent = TEXTS[problem].detail;
  }

  function waitingText(): string {
    const result = isOffline ? 'Still offline. ' : 'Still no answer. ';
    return `${hasTried ? result : ''}Next try ${inTime(nextTryAt - Date.now())}.`;
  }

  // By the clock, because timers stand still while the computer sleeps.
  function tick(): void {
    if (Date.now() < nextTryAt) {
      next!.textContent = waitingText();
      return;
    }
    attempt++;
    void tryNow();
  }

  function wait(): void {
    clearTimeout(giveUp);
    trying = false;
    button!.removeAttribute('aria-disabled');
    label!.textContent = buttonText;
    if (!waitsForConnection) return;
    nextTryAt = Date.now() + retryDelay(attempt);
    clearInterval(ticker);
    ticker = setInterval(tick, 1_000);
    tick();
    // Said once. The countdown would interrupt a screen reader every second.
    if (hasTried) status!.textContent = waitingText();
  }

  async function tryNow(): Promise<void> {
    if (trying) return;
    trying = true;
    clearInterval(ticker);
    // Not `disabled`, which would take the focus away.
    button!.setAttribute('aria-disabled', 'true');
    label!.textContent = 'Trying…';
    next!.textContent = '';
    status!.textContent = 'Trying to connect…';
    const [answer] = await Promise.all([
      retry().catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, TRYING_SHOWN_MS)),
    ]);
    hasTried = true;
    if (answer !== undefined && answer !== 'opening') {
      show(answer);
      trying = false;
      if (tryAgain) {
        tryAgain = false;
        void tryNow();
      } else {
        wait();
      }
      return;
    }
    label!.textContent = 'Opening…';
    status!.textContent = 'Opening Notesploy…';
    giveUp = setTimeout(wait, OPENING_LIMIT_MS);
    if (answer === undefined) window.location.href = page!.dataset.appUrl ?? '';
  }

  button.addEventListener('click', () => void tryNow());
  if (!waitsForConnection) return;
  window.addEventListener('online', () => {
    attempt = 0;
    if (trying) tryAgain = true;
    else void tryNow();
  });
  window.addEventListener('offline', () => show('offline'));
  wait();
}
