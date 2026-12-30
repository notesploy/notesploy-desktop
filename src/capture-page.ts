import { singleHttpUrl } from './quick-capture';

// The quick capture window while Notesploy is offline: a small form of the shell's own. What it
// saves goes to the outbox and is sent later. Like the offline page it is a data: page; its
// controls are driven by the preload, and it runs no script.

export const CAPTURE_CHANNEL = 'notesploy:offline-capture';
export const CAPTURE_TYPED_CHANNEL = 'notesploy:offline-capture-typed';
export const CAPTURE_NOTICE_CHANNEL = 'notesploy:offline-capture-notice';
export const EARLIER_TEXT_NOTICE =
  'This is what you wrote earlier. Save it first, or replace it.';

export const HIGHLIGHT_MIN = 20;
export const HIGHLIGHT_MAX = 60_000;

export interface CaptureContent {
  url?: string;
  text?: string;
}

/** What the share page's address holds: the link or the text from the clipboard. */
export function captureContent(shareUrl: string): CaptureContent {
  const params = URL.parse(shareUrl)?.searchParams;
  return {
    url: params?.get('url') ?? undefined,
    text: params?.get('text') ?? undefined,
  };
}

/**
 * The clipboard itself, because the address has room for only the beginning of a long text. One
 * character more than allowed stays in, so that the form says it is too long.
 */
export const clipboardContent = (text: string): CaptureContent => ({
  text: text.trim().slice(0, HIGHLIGHT_MAX + 1),
});

export interface CaptureInput {
  mode: 'note' | 'bookmark';
  body: Record<string, string>;
}

export type CaptureCheck =
  | { ok: true; capture: CaptureInput }
  | { ok: false; message: string };

/** Turns what the form sent into the request the server will get, or says what is wrong. */
export function parseCapture(value: unknown): CaptureCheck {
  const { text, linkOnly } = (value ?? {}) as {
    text?: unknown;
    linkOnly?: unknown;
  };
  const content = typeof text === 'string' ? text.trim() : '';
  if (content === '') return { ok: false, message: 'Add a link or some text.' };
  const url = singleHttpUrl(content);
  if (url !== undefined) {
    return {
      ok: true,
      capture: {
        mode: linkOnly === true ? 'bookmark' : 'note',
        body: { sourceUrl: url },
      },
    };
  }
  if (linkOnly === true) {
    return { ok: false, message: 'This is not a link. Use Save instead.' };
  }
  if (content.length < HIGHLIGHT_MIN) {
    return {
      ok: false,
      message: `Add a link, or at least ${HIGHLIGHT_MIN} characters of text.`,
    };
  }
  if (content.length > HIGHLIGHT_MAX) {
    return { ok: false, message: 'This text is too long to save in one go.' };
  }
  return {
    ok: true,
    capture: {
      mode: 'note',
      body: { kind: 'highlight', pastedText: content },
    },
  };
}

const escapeHtml = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const STYLES = `
  html { color-scheme: light; --bg: #fbfaff; --card: #ffffff; --fg: #17121f; --muted: #5b536a; --line: #d5cbe4; --accent: #623cad; --accent-fg: #ffffff; --hover: #eee8fb; --bad: #b42318; }
  html.dark { color-scheme: dark; --bg: #141019; --card: #231b2d; --fg: #f3edf9; --muted: #c5b8d2; --line: #423450; --accent: #b79af5; --accent-fg: #17121f; --hover: #342747; --bad: #fda29b; }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body {
    display: flex;
    flex-direction: column;
    padding: 56px 28px 28px;
    background: var(--bg);
    color: var(--fg);
    font: 15px/1.5 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif;
  }
  .drag { position: fixed; inset: 0 0 auto; height: 40px; app-region: drag; }
  h1 { margin: 0 0 4px; font-size: 20px; font-weight: 600; }
  p { margin: 0 0 20px; color: var(--muted); }
  form { display: flex; flex: 1; flex-direction: column; min-height: 0; }
  label { margin-bottom: 6px; font-weight: 500; }
  textarea {
    flex: 1;
    min-height: 120px;
    padding: 12px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--card);
    color: inherit;
    font: inherit;
    resize: none;
  }
  textarea:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  #message { min-height: 24px; margin: 8px 0; color: var(--bad); }
  #message.done { color: var(--fg); }
  .actions { display: flex; gap: 8px; }
  button {
    padding: 9px 18px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: transparent;
    color: inherit;
    font: inherit;
    font-weight: 500;
  }
  button:hover { background: var(--hover); }
  button.main { border-color: transparent; background: var(--accent); color: var(--accent-fg); }
  button:disabled { opacity: 0.5; }
`;

/** `networkUp` false is certain, true only means that there is some network. */
const whereItGoes = (networkUp: boolean) =>
  networkUp
    ? 'Can’t reach Notesploy right now. This is kept on this computer and saved when Notesploy answers again.'
    : 'You’re offline. This is kept on this computer and saved when you’re back online.';

export function renderCapturePage(
  content: CaptureContent,
  dark: boolean,
  networkUp = false,
): string {
  return `<!DOCTYPE html>
<html lang="en"${dark ? ' class="dark"' : ''}>
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <meta name="referrer" content="no-referrer">
  <title>Notesploy</title>
  <style>${STYLES}</style>
</head>
<body>
  <div class="drag" aria-hidden="true"></div>
  <h1>Save to Notesploy</h1>
  <p>${whereItGoes(networkUp)}</p>
  <form id="notesploy-capture">
    <label for="text">Link or text</label>
    <textarea id="text" autofocus>${escapeHtml(content.url ?? content.text ?? '')}</textarea>
    <div id="message" role="status"></div>
    <div class="actions">
      <button type="submit" class="main">Save</button>
      <button type="button" id="link-only">Save link only</button>
    </div>
  </form>
</body>
</html>`;
}

export function capturePageUrl(
  content: CaptureContent,
  dark: boolean,
  networkUp?: boolean,
): string {
  // Half a character, as a cut can leave it, cannot be encoded.
  const page = renderCapturePage(content, dark, networkUp).toWellFormed();
  return `data:text/html;charset=utf-8,${encodeURIComponent(page)}`;
}

export type CaptureReply = { ok: true } | { ok: false; message: string };

export interface CaptureFormDeps {
  save(value: { text: string; linkOnly: boolean }): Promise<CaptureReply>;
  /** Whether the form holds text of the user's own that is not kept yet. */
  typed(hasOwnText: boolean): void;
  onNotice(show: (message: string) => void): void;
}

/** Drives the form. Runs in the preload, and only on this page. */
export function connectCaptureForm({
  save,
  typed,
  onNotice,
}: CaptureFormDeps): void {
  if (window.location.protocol !== 'data:') return;
  const form = document.getElementById('notesploy-capture');
  const text = document.getElementById('text') as HTMLTextAreaElement | null;
  const message = document.getElementById('message');
  const linkOnly = document.getElementById('link-only');
  if (!form || !text || !message || !linkOnly) return;
  const buttons = [...form.querySelectorAll('button')];

  let hasOwnText = false;
  const setOwnText = (own: boolean) => {
    hasOwnText = own;
    typed(own);
  };
  // A reload shows the form as it was at first.
  setOwnText(false);
  text.addEventListener('input', () => {
    setOwnText(text.value !== text.defaultValue && text.value.trim() !== '');
  });
  // The main process then asks before the window is closed (askBeforeLeaving).
  window.addEventListener('beforeunload', (event) => {
    if (hasOwnText) event.preventDefault();
  });
  onNotice((notice) => {
    if (!text.readOnly) message.textContent = notice;
  });

  const submit = async (only: boolean) => {
    // The keys still work while the buttons do not, and a held key repeats.
    if (text.readOnly || buttons[0]?.disabled) return;
    for (const button of buttons) button.disabled = true;
    message.textContent = '';
    const reply = await save({ text: text.value, linkOnly: only }).catch(
      (): CaptureReply => ({
        ok: false,
        message: 'This could not be kept. Your text is still here.',
      }),
    );
    if (reply.ok) {
      message.className = 'done';
      message.textContent = 'Kept. It will be saved when you’re back online.';
      text.readOnly = true;
      setOwnText(false);
      return;
    }
    message.textContent = reply.message;
    for (const button of buttons) button.disabled = false;
    text.focus();
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void submit(false);
  });
  linkOnly.addEventListener('click', () => void submit(true));
  text.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    void submit(false);
  });
}
