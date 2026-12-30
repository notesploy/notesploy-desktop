import type { OfflineStatus } from './offline/offline-mode';

// The small note at the top of the window while Notesploy is offline, sends waiting changes or
// needs a decision. The preload draws it in a shadow root, so page styles and it do not mix.

export type PillState = 'offline' | 'sending' | 'attention';

export interface Pill {
  state: PillState;
  text: string;
}

const changes = (count: number) =>
  `${count} ${count === 1 ? 'change' : 'changes'}`;

/** What to show, or undefined when everything is in order. */
export function pillFor(status: OfflineStatus): Pill | undefined {
  const { offline, waiting, attention, signInToSend = 0 } = status;
  if (signInToSend > 0) {
    return {
      state: 'attention',
      text: `${changes(signInToSend)} ${signInToSend === 1 ? 'is' : 'are'} waiting. Sign in to send ${signInToSend === 1 ? 'it' : 'them'}.`,
    };
  }
  if (offline && attention > 0) {
    return {
      state: 'offline',
      text: `You’re offline · ${changes(attention)} ${attention === 1 ? 'needs' : 'need'} your attention`,
    };
  }
  if (offline) {
    return {
      state: 'offline',
      text:
        waiting > 0
          ? `You’re offline · ${changes(waiting)} waiting`
          : 'You’re offline',
    };
  }
  if (attention > 0) {
    return {
      state: 'attention',
      text: `${changes(attention)} ${attention === 1 ? 'needs' : 'need'} your attention`,
    };
  }
  if (waiting > 0) {
    return { state: 'sending', text: `Sending ${changes(waiting)}…` };
  }
  return undefined;
}

// A connection that is back within a moment is not worth a message.
export const PILL_DELAY_MS = 2_000;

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
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: default;
    /* It lies in the title strip, which otherwise moves the window. */
    app-region: no-drag;
  }
  button.dark { border-color: #423450; background: #231b2d; color: #f3edf9; box-shadow: 0 2px 8px rgb(0 0 0 / 40%); }
  button:focus-visible { outline: 2px solid #623cad; outline-offset: 2px; }
  button.dark:focus-visible { outline-color: #b79af5; }
  span.dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: #8a8199; }
  .sending span.dot { background: #623cad; }
  .attention span.dot { background: #c2410c; }
  @media print { button { display: none; } }
`;

/** Draws the note in the page. Runs in the preload's own world. */
export function createStatusPill(onClick: () => void) {
  let shown: Pill | undefined;
  let host: HTMLElement | undefined;
  let button: HTMLButtonElement | undefined;
  let label: HTMLElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function build() {
    host = document.createElement('notesploy-status');
    const root = host.attachShadow({ mode: 'closed' });
    // The page's security policy may refuse a style element, but not this.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLES);
    root.adoptedStyleSheets = [sheet];
    button = document.createElement('button');
    button.type = 'button';
    const dot = document.createElement('span');
    dot.className = 'dot';
    label = document.createElement('span');
    label.setAttribute('role', 'status');
    button.append(dot, label);
    button.addEventListener('click', onClick);
    root.append(button);
  }

  function draw() {
    timer = undefined;
    if (!shown) {
      host?.remove();
      return;
    }
    if (!host) build();
    if (!host || !button || !label) return;
    const dark = document.documentElement.classList.contains('dark');
    button.className = `${shown.state}${dark ? ' dark' : ''}`;
    label.textContent = shown.text;
    // The page may have replaced its whole document since.
    if (!host.isConnected) document.documentElement.append(host);
  }

  return {
    update(status: OfflineStatus): void {
      const next = pillFor(status);
      const wasShown = host?.isConnected === true;
      shown = next;
      if (!next || wasShown) {
        clearTimeout(timer);
        draw();
      } else {
        timer ??= setTimeout(draw, PILL_DELAY_MS);
      }
    },
    /** The page changed between light and dark. */
    refresh(): void {
      if (host?.isConnected) draw();
    },
  };
}
