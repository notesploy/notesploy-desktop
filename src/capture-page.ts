import type { CaptureStart } from './capture-clipboard';
import { loneLink, onlyLink } from './capture-input';
import { connectionProblem } from './connection-words';
import { PAGE_FONT, PAGE_THEME } from './page-theme';

// The quick capture form: a small page of the shell's own, online and offline. It is a data: page,
// so it is there at once, asks the network for nothing, and keeps what is on the clipboard on this
// computer until it is saved. Its controls are driven by the preload, and it runs no script.

/** The form to the main process. */
export const CAPTURE_CHANNEL = 'notesploy:capture-save';
export const CAPTURE_TYPED_CHANNEL = 'notesploy:capture-typed';
export const CAPTURE_FINISH_CHANNEL = 'notesploy:capture-finish';
/** The main process to the form. */
export const CAPTURE_SHOW_CHANNEL = 'notesploy:capture-show';

/** What the form is told while it is open. */
export type CaptureShow =
  /** New content, for a form that holds nothing of the user's own. */
  | { type: 'start'; start: CaptureStart }
  | { type: 'notice'; text: string }
  /** A line about the connection, or nothing while there is one. */
  | { type: 'connection'; line: string }
  | { type: 'theme'; dark: boolean };

export type CaptureReply =
  | { state: 'saved'; title: string; text: string; canOpen: boolean }
  /** Nothing is saved. The form keeps the text and says why. */
  | { state: 'refused'; message: string };

export type CaptureFinish = 'open' | 'close';

export const NOT_KEPT =
  'This could not be saved on this computer. Copy your text before you close this window.';

export type CaptureConnection = 'online' | 'offline' | 'unreachable';

/** The quiet line under the field while Notesploy cannot be reached. */
export function connectionLine(connection: CaptureConnection): string {
  if (connection === 'online') return '';
  const what = connectionProblem(connection === 'unreachable');
  return `${what}. What you save is kept on this computer and sent later.`;
}

const escapeHtml = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

// The title lies in the strip that moves the window, clear of the window's own buttons.
const STYLES = `
  ${PAGE_THEME}
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body {
    display: flex;
    flex-direction: column;
    background: var(--bg);
    color: var(--fg);
    font: 14px/20px ${PAGE_FONT};
    -webkit-font-smoothing: antialiased;
  }
  [hidden] { display: none !important; }
  header {
    flex: none;
    display: flex;
    align-items: center;
    height: env(titlebar-area-height, 40px);
    margin-left: env(titlebar-area-x, 0);
    width: env(titlebar-area-width, 100%);
    padding: 0 16px;
    app-region: drag;
  }
  h1 { margin: 0; color: var(--muted); font-size: 13px; font-weight: 600; }
  p { margin: 0; }
  form { flex: 1; display: flex; flex-direction: column; min-height: 0; padding: 0 16px 16px; }
  textarea {
    flex: 1;
    min-height: 64px;
    width: 100%;
    padding: 12px 14px;
    border: 1px solid var(--field-line);
    border-radius: 10px;
    background: var(--card);
    color: inherit;
    font: 16px/24px ${PAGE_FONT};
    resize: none;
  }
  textarea::placeholder { color: var(--muted); opacity: 1; }
  textarea:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; border-color: transparent; }
  textarea[aria-invalid] { border-color: var(--bad); }
  textarea[aria-invalid]:focus-visible { outline-color: var(--bad); }
  #message { min-height: 20px; margin: 8px 0; color: var(--muted); overflow-wrap: anywhere; }
  #message.bad { color: var(--bad); }
  #message.note { color: var(--fg); }
  footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; }
  .hint { color: var(--muted); font-size: 13px; }
  kbd {
    padding: 1px 5px;
    border: 1px solid var(--line);
    border-radius: 5px;
    background: var(--card);
    font: 12px/16px ${PAGE_FONT};
  }
  .actions { display: flex; gap: 8px; margin-left: auto; }
  button {
    min-height: 36px;
    padding: 7px 16px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: transparent;
    color: inherit;
    font: 500 14px/20px ${PAGE_FONT};
    white-space: nowrap;
  }
  button:hover { background: var(--hover); }
  button.main { border-color: transparent; background: var(--accent); color: var(--accent-fg); }
  button.main:hover { background: var(--accent-hover); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  button:disabled { opacity: 0.6; }
  button.main:disabled { background: var(--accent); }
  #done {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 8px 24px 40px;
    text-align: center;
  }
  #done svg { flex: none; width: 36px; height: 36px; margin-bottom: 12px; color: var(--accent); }
  h2 { margin: 0 0 4px; font-size: 18px; line-height: 24px; font-weight: 600; }
  #done-text { margin-bottom: 16px; color: var(--muted); }
  #done .hint { margin-top: 12px; }
`;

const CHECK = `<svg viewBox="0 0 36 36" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="18" r="16"/><path d="m11.5 18.5 4.5 4.5 9-10"/></svg>`;

export interface CapturePageOptions {
  start: CaptureStart;
  dark: boolean;
  /** From connectionLine(). */
  connection: string;
  isMac: boolean;
}

export function renderCapturePage({
  start,
  dark,
  connection,
  isMac,
}: CapturePageOptions): string {
  const notice = start.notice ?? '';
  const isLink = loneLink(start.text) !== undefined;
  const hidden = (when: boolean) => (when ? ' hidden' : '');
  return `<!DOCTYPE html>
<html lang="en"${dark ? ' class="dark"' : ''}>
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <meta name="referrer" content="no-referrer">
  <title>Quick capture</title>
  <style>${STYLES}</style>
</head>
<body>
  <header><h1>Quick capture</h1></header>
  <form id="notesploy-capture">
    <textarea id="text" autofocus aria-label="Link or text" aria-describedby="message hint" placeholder="Paste a link or write something">
${escapeHtml(start.text)}</textarea>
    <p id="message" role="status" class="${notice === '' ? '' : 'note'}" data-connection="${escapeHtml(connection)}">${escapeHtml(notice || connection)}</p>
    <footer>
      <p class="hint" id="hint"><span id="link-key"${hidden(!isLink)}><kbd>Enter</kbd></span><span id="text-key"${hidden(isLink)}><kbd>${isMac ? '⌘' : 'Ctrl'}</kbd> <kbd>Enter</kbd></span> to save · <kbd>Esc</kbd> to close</p>
      <div class="actions">
        <button type="button" id="link-only"${hidden(onlyLink(start.text) === undefined)}>Save link only</button>
        <button type="submit" id="save" class="main">Save</button>
      </div>
    </footer>
  </form>
  <section id="done" aria-labelledby="done-title" hidden>
    ${CHECK}
    <h2 id="done-title"></h2>
    <p id="done-text"></p>
    <button type="button" id="open" class="main" aria-describedby="done-title done-text">Open</button>
    <button type="button" id="close" class="main" aria-describedby="done-title done-text">Close</button>
    <p class="hint"><kbd>Esc</kbd> to close</p>
  </section>
</body>
</html>`;
}

export function capturePageUrl(options: CapturePageOptions): string {
  // Half a character, as a cut can leave it, cannot be encoded.
  const page = renderCapturePage(options).toWellFormed();
  return `data:text/html;charset=utf-8,${encodeURIComponent(page)}`;
}

export interface CaptureFormDeps {
  save(value: { text: string; linkOnly: boolean }): Promise<CaptureReply>;
  /** Whether the form holds text of the user's own that is not saved yet. */
  typed(hasOwnText: boolean): void;
  finish(action: CaptureFinish): void;
  onShow(listener: (show: CaptureShow) => void): void;
}

/** How long "Saved" stays when nobody touches the window. */
export const CLOSE_AFTER_MS = 2_500;
/** The Enter that saved may be pressed twice. That is no wish to open the note. */
export const ENTER_RESTS_MS = 700;

/** Drives the form. Runs in the preload, and only on this page. */
export function connectCaptureForm({
  save,
  typed,
  finish,
  onShow,
}: CaptureFormDeps): void {
  if (window.location.protocol !== 'data:') return;
  const element = <T extends HTMLElement>(id: string) =>
    document.getElementById(id) as T | null;
  const form = element('notesploy-capture');
  const text = element<HTMLTextAreaElement>('text');
  const message = element('message');
  const linkKey = element('link-key');
  const textKey = element('text-key');
  const linkOnly = element<HTMLButtonElement>('link-only');
  const saveButton = element<HTMLButtonElement>('save');
  const done = element('done');
  const doneTitle = element('done-title');
  const doneText = element('done-text');
  const openButton = element<HTMLButtonElement>('open');
  const closeButton = element<HTMLButtonElement>('close');
  if (!form || !text || !message || !linkKey || !textKey || !linkOnly) return;
  if (!saveButton || !done || !doneTitle || !doneText) return;
  if (!openButton || !closeButton) return;

  let phase: 'writing' | 'saving' | 'done' = 'writing';
  let hasOwnText = false;
  let doneAt = 0;

  const setOwnText = (own: boolean) => {
    hasOwnText = own;
    typed(own);
  };
  const say = (line: string, tone: 'note' | 'bad' | '' = '') => {
    message.textContent = line || (message.dataset.connection ?? '');
    message.className = line ? tone : '';
    if (tone === 'bad') text.setAttribute('aria-invalid', 'true');
    else text.removeAttribute('aria-invalid');
  };
  /** Which key saves, and whether there is one link that could be saved alone. */
  const describe = () => {
    const isLink = loneLink(text.value) !== undefined;
    linkKey.hidden = !isLink;
    textKey.hidden = isLink;
    linkOnly.hidden = onlyLink(text.value) === undefined;
  };
  /** What was copied is selected, so that typing replaces it, as in an address bar. */
  const selectAll = () => {
    text.focus();
    text.select();
    text.scrollTop = 0;
  };
  const setBusy = (busy: boolean) => {
    text.readOnly = busy;
    linkOnly.disabled = busy;
    saveButton.disabled = busy;
    saveButton.textContent = busy ? 'Saving…' : 'Save';
  };

  // A reload shows the form as it was at first.
  setOwnText(false);
  selectAll();

  text.addEventListener('input', () => {
    setOwnText(text.value !== text.defaultValue && text.value.trim() !== '');
    say('');
    describe();
  });
  // The main process then asks before the window is closed. While the text is being saved, it is
  // safe with the main process.
  window.addEventListener('beforeunload', (event) => {
    if (hasOwnText && phase === 'writing') event.preventDefault();
  });

  // "Saved" goes away by itself, but not from under somebody's hands.
  let closing: ReturnType<typeof setTimeout> | undefined;
  const stay = () => clearTimeout(closing);
  const closeSoon = () => {
    stay();
    if (phase === 'done') {
      closing = setTimeout(() => finish('close'), CLOSE_AFTER_MS);
    }
  };
  const isResting = () => Date.now() - doneAt < ENTER_RESTS_MS;
  let pointer: string | undefined;
  window.addEventListener('pointermove', (event) => {
    // The browser also reports a pointer that rests while the page changes under it.
    const place = `${event.screenX},${event.screenY}`;
    if (pointer !== undefined && place !== pointer) stay();
    pointer = place;
  });
  document.documentElement.addEventListener('pointerleave', closeSoon);
  window.addEventListener('blur', closeSoon);
  window.addEventListener(
    'keydown',
    (event) => {
      if (phase !== 'done') return;
      // The key that saved, still held down.
      if (event.repeat) event.preventDefault();
      else if (!isResting()) stay();
    },
    true,
  );

  const show = (reply: Extract<CaptureReply, { state: 'saved' }>) => {
    phase = 'done';
    doneAt = Date.now();
    setOwnText(false);
    doneTitle.textContent = reply.title;
    doneText.textContent = reply.text;
    openButton.hidden = !reply.canOpen;
    closeButton.hidden = reply.canOpen;
    form.hidden = true;
    done.hidden = false;
    (reply.canOpen ? openButton : closeButton).focus();
    closeSoon();
  };

  const submit = async (only: boolean) => {
    if (phase !== 'writing') return;
    phase = 'saving';
    setBusy(true);
    say('');
    const reply = await save({ text: text.value, linkOnly: only }).catch(
      (): CaptureReply => ({ state: 'refused', message: NOT_KEPT }),
    );
    setBusy(false);
    if (reply.state === 'saved') {
      show(reply);
      return;
    }
    phase = 'writing';
    say(reply.message, 'bad');
    text.focus();
  };

  onShow((shown) => {
    if (shown.type === 'theme') {
      document.documentElement.classList.toggle('dark', shown.dark);
    } else if (shown.type === 'connection') {
      const before = message.dataset.connection ?? '';
      message.dataset.connection = shown.line;
      if (message.textContent === before) say('');
    } else if (shown.type === 'notice') {
      if (phase !== 'writing') return;
      say(shown.text, 'note');
      text.focus();
    } else if (phase !== 'saving' && !hasOwnText) {
      stay();
      phase = 'writing';
      done.hidden = true;
      form.hidden = false;
      text.defaultValue = shown.start.text;
      text.value = shown.start.text;
      say(shown.start.notice ?? '', 'note');
      describe();
      selectAll();
      setOwnText(false);
    }
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void submit(false);
  });
  linkOnly.addEventListener('click', () => void submit(true));
  text.addEventListener('keydown', (event) => {
    // Enter also confirms a word in an input method editor; that one is not for the form.
    if (event.key !== 'Enter' || event.isComposing) return;
    const isSave = event.ctrlKey || event.metaKey;
    if (!isSave && (event.shiftKey || loneLink(text.value) === undefined)) {
      return;
    }
    event.preventDefault();
    if (!event.repeat) void submit(false);
  });
  openButton.addEventListener('click', (event) => {
    // No detail: it was a key.
    if (event.detail !== 0 || !isResting()) finish('open');
  });
  closeButton.addEventListener('click', () => finish('close'));
}
