import { connectionProblem, nextTry } from './connection-words';
import type { OfflineStatus } from './offline/offline-mode';

// The small note at the top of the window while Notesploy cannot be reached, sends waiting changes,
// updates the offline copy or needs a decision. The preload draws it in a shadow root, so page
// styles and it do not mix.

export type PillState =
  | 'offline'
  | 'attention'
  | 'sending'
  | 'paused'
  | 'updating'
  // Only for a moment, once everything has been sent.
  | 'saved';

export interface Pill {
  state: PillState;
  text: string;
  /** For a narrow window, where it would lie over the page's own title and buttons. */
  short: string;
  /** What a click does, and when the next try is. */
  title: string;
}

const changes = (count: number) =>
  `${count} ${count === 1 ? 'change' : 'changes'}`;

const SHOW_COPY = 'Show offline copy';
const SHOW_MORE = 'Click for details.';

/** What to show, or undefined when everything is in order. */
export function pillFor(
  status: OfflineStatus,
  now = Date.now(),
): Pill | undefined {
  const { offline, networkUp, waiting, attention, nextTryAt } = status;
  const { signInToSend = 0 } = status;
  const isOne = attention === 1;
  if (signInToSend > 0) {
    const one = signInToSend === 1;
    return {
      state: 'attention',
      text: `${changes(signInToSend)} ${one ? 'is' : 'are'} waiting. Sign in to send ${one ? 'it' : 'them'}.`,
      short: `${signInToSend} waiting · Sign in`,
      title: 'Show what this means',
    };
  }
  if (offline && attention > 0) {
    return {
      state: 'offline',
      text: `${connectionProblem(networkUp)} · ${changes(attention)} ${isOne ? 'needs' : 'need'} your attention`,
      short: `${networkUp ? 'Can’t connect' : 'Offline'} · ${attention} to review`,
      title: `${nextTry(nextTryAt, now)} ${SHOW_MORE}`,
    };
  }
  if (offline) {
    const unsent = waiting > 0;
    return {
      state: 'offline',
      text: `${connectionProblem(networkUp)}${unsent ? ` · ${changes(waiting)} waiting` : ''}`,
      short: `${networkUp ? 'Can’t connect' : 'Offline'}${unsent ? ` · ${waiting} waiting` : ''}`,
      title: `${nextTry(nextTryAt, now)} ${SHOW_MORE}`,
    };
  }
  if (attention > 0) {
    return {
      state: 'attention',
      text: `${changes(attention)} ${isOne ? 'needs' : 'need'} your attention · Review`,
      short: `${changes(attention)} · Review`,
      title: isOne ? 'Review this change' : 'Review these changes',
    };
  }
  if (waiting > 0 && nextTryAt !== undefined && nextTryAt > now) {
    return {
      state: 'paused',
      text: `${changes(waiting)} not sent yet`,
      short: `${waiting} not sent yet`,
      title: `${nextTry(nextTryAt, now)} ${SHOW_MORE}`,
    };
  }
  if (waiting > 0) {
    return {
      state: 'sending',
      text: `Sending ${changes(waiting)}…`,
      short: `Sending ${waiting}…`,
      title: SHOW_COPY,
    };
  }
  if (status.updating) {
    return {
      state: 'updating',
      text: 'Updating offline copy…',
      short: 'Updating…',
      title: SHOW_COPY,
    };
  }
  return undefined;
}

const SAVED: Pill = {
  state: 'saved',
  text: 'All changes are saved',
  short: 'All saved',
  title: SHOW_COPY,
};

// A connection that is back within a moment is not worth a message. It also keeps clear of the
// moment in which the web app takes over the document it was sent.
export const PILL_DELAY_MS = 2_000;
// Asked for by the user, who is waiting for a sign of it.
export const UPDATING_DELAY_MS = 300;
export const SAVED_SHOWN_MS = 2_000;
// A screen reader only announces what changes in an element it knows already.
export const ANNOUNCE_AFTER_MS = 200;
/** On <html> while the note is shown, so the page can make room for it. */
export const STATUS_ATTRIBUTE = 'data-desktop-status';

const STYLES = `
  :host { all: initial; }
  button {
    position: fixed;
    left: 50%;
    top: 5px;
    transform: translateX(-50%);
    z-index: 2147483000;
    display: flex;
    align-items: center;
    gap: 8px;
    max-width: calc(100vw - 32px);
    padding: 4px 12px;
    border: 1px solid #e2dbee;
    border-radius: 999px;
    background: #ffffff;
    color: #17121f;
    box-shadow: 0 2px 8px rgb(23 18 31 / 14%);
    font: 500 13px/18px 'Figtree Variable', system-ui, -apple-system, 'Segoe UI', sans-serif;
    white-space: nowrap;
    cursor: pointer;
    /* It lies in the title strip, which otherwise moves the window. */
    app-region: no-drag;
  }
  button:hover { background: #eee8fb; }
  button.dark { border-color: #423450; background: #231b2d; color: #f3edf9; box-shadow: 0 2px 8px rgb(0 0 0 / 40%); }
  button.dark:hover { background: #342747; }
  button:focus-visible { outline: 2px solid #623cad; outline-offset: 2px; }
  button.dark:focus-visible { outline-color: #b79af5; }
  span.long, span.short { overflow: hidden; text-overflow: ellipsis; }
  span.short { display: none; }
  @media (width < 1024px) {
    span.long { display: none; }
    span.short { display: inline; }
  }
  span.dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: #8a8199; }
  .sending span.dot, .updating span.dot { background: #623cad; }
  .attention span.dot { background: #c2410c; }
  .saved span.dot { background: #15803d; }
  .dark span.dot { background: #afa1bf; }
  .dark.sending span.dot, .dark.updating span.dot { background: #b79af5; }
  .dark.attention span.dot { background: #f2703f; }
  .dark.saved span.dot { background: #4ade80; }
  .unseen { position: fixed; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  @media print { button { display: none; } }
`;

/** Draws the note in the page. Runs in the preload's own world. */
export function createStatusPill(onClick: () => void) {
  let status: OfflineStatus | undefined;
  let shown: Pill | undefined;
  let host: HTMLElement | undefined;
  let button: HTMLButtonElement | undefined;
  let long: HTMLElement | undefined;
  let short: HTMLElement | undefined;
  let announcer: HTMLElement | undefined;
  let drawTimer: ReturnType<typeof setTimeout> | undefined;
  let savedTimer: ReturnType<typeof setTimeout> | undefined;
  let announceTimer: ReturnType<typeof setTimeout> | undefined;
  // The first report comes while the page is still being taken over.
  let firstReportAt: number | undefined;

  const element = (name: string, className: string) => {
    const made = document.createElement(name);
    made.className = className;
    return made;
  };

  function build() {
    host = document.createElement('notesploy-status');
    const root = host.attachShadow({ mode: 'closed' });
    // The page's security policy may refuse a style element, but not this.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLES);
    root.adoptedStyleSheets = [sheet];
    button = document.createElement('button');
    button.type = 'button';
    long = element('span', 'long');
    short = element('span', 'short');
    button.append(element('span', 'dot'), long, short);
    button.addEventListener('click', onClick);
    // The time of the next try goes on while the note stays the same.
    button.addEventListener('pointerenter', refreshTitle);
    button.addEventListener('focus', refreshTitle);
    // Beside the button: what is inside one is part of its name, and not announced.
    announcer = element('div', 'unseen');
    announcer.setAttribute('role', 'status');
    root.append(button, announcer);
  }

  function refreshTitle() {
    if (!button || !shown) return;
    const now = shown === SAVED || !status ? shown : pillFor(status);
    button.title = (now ?? shown).title;
  }

  function announce(text: string) {
    clearTimeout(announceTimer);
    announceTimer = setTimeout(() => {
      if (announcer && announcer.textContent !== text) {
        announcer.textContent = text;
      }
    }, ANNOUNCE_AFTER_MS);
  }

  function draw() {
    clearTimeout(drawTimer);
    drawTimer = undefined;
    const page = document.documentElement;
    if (!shown) {
      clearTimeout(announceTimer);
      if (announcer) announcer.textContent = '';
      host?.remove();
      page.removeAttribute(STATUS_ATTRIBUTE);
      return;
    }
    if (!host) build();
    if (!host || !button || !long || !short) return;
    const dark = page.classList.contains('dark');
    button.className = `${shown.state}${dark ? ' dark' : ''}`;
    long.textContent = shown.text;
    short.textContent = shown.short;
    refreshTitle();
    // The page keeps the room it has made until the note is gone.
    if (shown.state !== 'saved')
      page.setAttribute(STATUS_ATTRIBUTE, shown.state);
    // The page may have replaced its whole document since.
    if (!host.isConnected) page.append(host);
    announce(shown.text);
  }

  return {
    update(next: OfflineStatus): void {
      const hadWaiting = (status?.waiting ?? 0) > 0;
      const isDrawn = host?.isConnected === true;
      firstReportAt ??= Date.now();
      status = next;
      const pill = pillFor(next);
      if (!pill && isDrawn && next.allSent && hadWaiting) {
        shown = SAVED;
        draw();
        savedTimer = setTimeout(() => {
          shown = undefined;
          draw();
        }, SAVED_SHOWN_MS);
        return;
      }
      // It goes away by itself.
      if (!pill && isDrawn && shown === SAVED) return;
      clearTimeout(savedTimer);
      shown = pill;
      if (!pill || isDrawn) {
        draw();
        return;
      }
      const isSettled = Date.now() - firstReportAt >= PILL_DELAY_MS;
      drawTimer ??= setTimeout(
        draw,
        pill.state === 'updating' && isSettled
          ? UPDATING_DELAY_MS
          : PILL_DELAY_MS,
      );
    },
    /** The page changed between light and dark. */
    refresh(): void {
      if (host?.isConnected) draw();
    },
  };
}
