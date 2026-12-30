import { PAGE_FONT, PAGE_THEME } from './page-theme';
import type { Choice, Question } from './review-deck';
import { compareTexts, type Piece } from './text-diff';

// The page of the review window (review-window.ts): the versions of a note side by side with their
// differences marked, or one text, and the buttons that decide about it.
//
// The page is the same for every question and runs no script of its own. The texts come over IPC
// and are put in place as plain text by the preload, so nothing in a note is ever read as HTML.

export const REVIEW_REQUEST_CHANNEL = 'notesploy:review';
export const REVIEW_VIEW_CHANNEL = 'notesploy:review-view';

/** What the window shows. */
export interface ReviewView {
  dark: boolean;
  /** Changes with every question that takes the place of another one. */
  step: number;
  /** Changes with the content as well. A choice counts only for what was on the screen. */
  version: number;
  question: Question;
  position: { number: number; total: number; unit: string };
  /** News about the last thing the user did. */
  message: string;
  /** Something is being carried out, so the buttons do nothing. */
  busy: boolean;
}

export type ReviewRequest =
  // The page has loaded and is listening.
  | { type: 'ready' }
  | { type: 'close' }
  | { type: 'step'; by: 1 | -1 }
  | { type: 'press'; version: number; choice: Choice }
  | { type: 'copy'; version: number; pane: number };

const CHOICES: ReadonlySet<unknown> = new Set<Choice>([
  'mine',
  'other',
  'both',
  'again',
  'bookmark',
  'remove',
]);

/** Checks a message from the window's preload. */
export function parseReviewRequest(value: unknown): ReviewRequest | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { type, by, version, choice, pane } = value as Record<string, unknown>;
  switch (type) {
    case 'ready':
    case 'close':
      return { type };
    case 'step':
      return by === 1 || by === -1 ? { type, by } : undefined;
    case 'press':
      return Number.isInteger(version) && CHOICES.has(choice)
        ? { type, version: version as number, choice: choice as Choice }
        : undefined;
    case 'copy':
      return Number.isInteger(version) && (pane === 0 || pane === 1)
        ? { type, version: version as number, pane }
        : undefined;
    default:
      return undefined;
  }
}

export const differencesText = (changes: number): string =>
  changes === 0
    ? 'Both versions are the same'
    : `${changes} ${changes === 1 ? 'difference' : 'differences'}`;

const SPOKEN_LENGTH = 200;

/** One difference in words, for somebody who hears the page. */
export function describeDifference(
  number: number,
  total: number,
  [mine, other]: [label: string, text: string][],
): string {
  const say = ([label, text]: [string, string]) => {
    const words = text.trim().replace(/\s+/g, ' ');
    if (words === '') {
      return `${label} has ${text === '' ? 'nothing here' : 'only space here'}.`;
    }
    const shown =
      words.length > SPOKEN_LENGTH
        ? `${words.slice(0, SPOKEN_LENGTH).toWellFormed()}…`
        : words;
    return `${label}: ${shown}`;
  };
  return `Difference ${number} of ${total}. ${say(mine)} ${say(other)}`;
}

const STYLES = `${PAGE_THEME}
  html { --mark: #ffe08a; --mark-line: #8a5a00; --mark-now: #ffc53d; }
  html.dark { --mark: #57430f; --mark-line: #f0c04a; --mark-now: #7d5f0e; }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body {
    display: flex;
    flex-direction: column;
    padding: 48px 28px 24px;
    background: var(--bg);
    color: var(--fg);
    font: 15px/1.5 ${PAGE_FONT};
  }
  [hidden] { display: none !important; }
  .drag { position: fixed; z-index: 1; inset: 0 0 auto; height: 40px; background: var(--bg); app-region: drag; }
  .hidden-text { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  main { display: flex; flex: 1; flex-direction: column; min-height: 0; }
  .pager { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; color: var(--muted); font-size: 14px; }
  h1 { margin: 0 0 4px; font-size: 20px; font-weight: 600; line-height: 1.35; overflow-wrap: anywhere; }
  h1:focus { outline: 0; }
  #detail { max-width: 76ch; margin: 0; color: var(--muted); text-wrap: pretty; }
  /* Next to the buttons, where the user is looking. It takes no room while there is no news. */
  #message { max-width: 76ch; font-weight: 500; text-wrap: pretty; }
  #message:not(:empty) { margin-top: 12px; }
  #panes { display: grid; flex: 1; margin-top: 20px; grid-auto-columns: minmax(0, 1fr); grid-auto-flow: column; gap: 16px; min-height: 0; }
  #panes.single { flex: 0 1 auto; }
  .pane { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
  .pane header { display: flex; align-items: flex-end; gap: 12px; margin-bottom: 8px; }
  .pane header div { flex: 1; min-width: 0; }
  h2 { margin: 0; font-size: 15px; font-weight: 600; }
  .note { margin: 0; color: var(--muted); font-size: 13px; }
  .text {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 14px 16px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: var(--card);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    user-select: text;
  }
  .text.empty { color: var(--muted); }
  mark { border-bottom: 2px solid var(--mark-line); border-radius: 2px; background: var(--mark); color: inherit; }
  mark.now { background: var(--mark-now); outline: 2px solid var(--mark-line); }
  /* This version has nothing where the other one has something, or only an end of a line. */
  mark.nothing { margin: 0 1px; padding: 0 1px; border: 0; background: var(--mark-line); }
  mark.break::before { content: '↵'; }
  #differences { display: flex; align-items: center; gap: 8px; margin-top: 12px; color: var(--muted); font-size: 14px; }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
  #leave { margin-left: auto; }
  button {
    padding: 8px 16px;
    border: 1px solid var(--field-line);
    border-radius: 10px;
    background: var(--card);
    color: var(--fg);
    font: inherit;
    font-weight: 500;
  }
  button.small { padding: 3px 10px; border-radius: 8px; border-color: var(--line); font-size: 13px; }
  #leave { border-color: transparent; background: transparent; }
  button:hover { background: var(--hover); }
  button:disabled, button[aria-disabled='true'] { opacity: 0.5; }
  button:focus-visible, .text:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  /* Nothing left to compare: a short message in the middle of the window. */
  html.message-only main { justify-content: center; align-items: center; text-align: center; }
  html.message-only #panes { display: none; }
  html.message-only .actions { justify-content: center; }
  html.message-only #leave { margin: 0; border-color: var(--field-line); background: var(--card); }
  @media (max-width: 720px) {
    body { padding: 44px 16px 16px; }
    #panes { grid-auto-flow: row; grid-auto-columns: auto; grid-auto-rows: minmax(150px, 1fr); }
    .actions button { flex: 1 1 auto; }
    #leave { margin-left: 0; }
  }
  /* Too low for the texts to have room between the heading and the buttons: the page scrolls. */
  @media (max-height: 520px), (max-width: 720px) and (max-height: 700px) {
    html:not(.message-only) body { display: block; height: auto; }
    .text { max-height: 60vh; min-height: 72px; }
    #panes { grid-auto-rows: auto; }
    /* The buttons stay in reach, and cover nothing that has the focus. */
    html { scroll-padding-bottom: 88px; }
    .actions { position: sticky; bottom: 0; padding: 12px 0; margin-top: 4px; background: var(--bg); }
  }
  @media (forced-colors: active) {
    mark { background: Mark; color: MarkText; }
    mark.nothing { background: Highlight; }
  }
`;

export function renderReviewPage(dark: boolean): string {
  return `<!DOCTYPE html>
<html lang="en"${dark ? ' class="dark"' : ''}>
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <title>Notesploy</title>
  <style>${STYLES}</style>
</head>
<body>
  <div class="drag" aria-hidden="true"></div>
  <main>
    <div class="pager" id="pager" role="group" aria-label="Place in the list" hidden>
      <span id="position"></span>
      <button type="button" class="small" id="previous">Previous</button>
      <button type="button" class="small" id="next">Next</button>
    </div>
    <h1 id="heading" tabindex="-1" aria-describedby="detail"></h1>
    <p id="detail"></p>
    <div id="panes"></div>
    <div id="differences" role="group" aria-label="Differences" hidden>
      <span id="count"></span>
      <button type="button" class="small" id="difference-previous" aria-label="Previous difference" title="Previous difference (Shift+F7)">Previous</button>
      <button type="button" class="small" id="difference-next" aria-label="Next difference" title="Next difference (F7)">Next</button>
    </div>
    <div id="message" role="status"></div>
    <div class="actions" id="actions">
      <button type="button" id="leave" title="Esc"></button>
    </div>
    <div class="hidden-text" id="spoken" role="status"></div>
  </main>
</body>
</html>`;
}

export const reviewPageUrl = (dark: boolean): string =>
  `data:text/html;charset=utf-8,${encodeURIComponent(renderReviewPage(dark))}`;

export interface ReviewPageDeps {
  send(request: ReviewRequest): void;
  onView(show: (view: ReviewView) => void): void;
}

const find = <E extends HTMLElement>(id: string) =>
  document.getElementById(id) as E;

function element(tag: string, className = '', text = ''): HTMLElement {
  const made = document.createElement(tag);
  if (className) made.className = className;
  if (text) made.textContent = text;
  return made;
}

/** Puts the pieces of a text into place. Returns the marked ones, by their difference. */
function fill(box: HTMLElement, pieces: Piece[]): HTMLElement[] {
  const marks: HTMLElement[] = [];
  const nodes = pieces.map(({ text, change }) => {
    if (change === undefined) return document.createTextNode(text);
    const isBreak = text !== '' && text.replace(/[\r\n]+/g, '') === '';
    const mark = element(
      'mark',
      text === '' ? 'nothing' : isBreak ? 'break' : '',
      text,
    );
    marks[change] = mark;
    return mark;
  });
  box.replaceChildren(...nodes);
  return marks;
}

/** Drives the page. Runs in the preload of the review window, and only there. */
export function connectReviewPage({ send, onView }: ReviewPageDeps): void {
  const root = document.documentElement;
  const heading = find('heading');
  const panes = find('panes');
  const actions = find('actions');
  const leave = find('leave');
  const spoken = find('spoken');
  const [previous, next] = ['previous', 'next'].map((id) =>
    find<HTMLButtonElement>(id),
  );

  let shown: ReviewView | undefined;
  // The differences of the two texts: where they are in each, and the one that is pointed out.
  let boxes: HTMLElement[] = [];
  let marks: HTMLElement[][] = [];
  let total = 0;
  let current = 0;

  const count = () => {
    find('count').textContent =
      total > 1
        ? `Difference ${current + 1} of ${total}`
        : differencesText(total);
  };

  function pointOut(index: number, isAsked: boolean): void {
    if (total === 0) return;
    for (const list of marks) list[current]?.classList.remove('now');
    current = (index + total) % total;
    marks.forEach((list, side) => {
      const mark = list[current];
      const box = boxes[side];
      if (!mark || !box) return;
      mark.classList.add('now');
      // A third from the top, so that what comes before it can be read as well.
      box.scrollTop = mark.offsetTop - box.clientHeight / 3;
    });
    count();
    if (!isAsked || !shown) return;
    boxes[0]?.closest('.pane')?.scrollIntoView({ block: 'nearest' });
    const texts = shown.question.panes.map(
      ({ label }, side): [string, string] => [
        label,
        marks[side]?.[current]?.textContent ?? '',
      ],
    );
    spoken.textContent = describeDifference(current + 1, total, texts);
  }

  function showPanes({ question, version }: ReviewView): void {
    const headers = question.panes.map(
      ({ label, note, text, copyLabel }, index) => {
        const pane = element('section', 'pane');
        const title = element('h2', '', label);
        const source = element('p', 'note', note);
        title.id = `label-${index}`;
        source.id = `note-${index}`;
        pane.setAttribute('aria-labelledby', title.id);
        const copy = element('button', 'small', 'Copy') as HTMLButtonElement;
        copy.type = 'button';
        copy.setAttribute('aria-label', copyLabel);
        copy.addEventListener('click', () =>
          send({ type: 'copy', version, pane: index }),
        );
        const names = element('div');
        names.append(title, source);
        const header = element('header');
        header.append(names, copy);
        const box = element('div', 'text');
        // With the keyboard, it can be scrolled once it has the focus.
        box.tabIndex = 0;
        box.setAttribute('role', 'region');
        box.setAttribute('aria-labelledby', `${title.id} ${source.id}`);
        if (text === '') {
          box.classList.add('empty');
          box.textContent = 'This version is empty.';
        } else box.textContent = text;
        pane.append(header, box);
        return { pane, box };
      },
    );
    boxes = headers.map(({ box }) => box);
    marks = [];
    total = 0;
    current = 0;
    panes.classList.toggle('single', headers.length === 1);
    panes.replaceChildren(...headers.map(({ pane }) => pane));
    const [one, other] = question.panes;
    if (one && other) {
      const comparison = compareTexts(one.text, other.text);
      total = comparison.changes;
      [comparison.one, comparison.other].forEach((pieces, side) => {
        // An empty version is all difference, and says so already.
        if (question.panes[side].text === '') return;
        marks[side] = fill(boxes[side], pieces);
      });
    }
    find('differences').hidden = !other;
    for (const id of ['difference-previous', 'difference-next']) {
      find(id).hidden = total < 2;
    }
    count();
    pointOut(0, false);
  }

  function showButtons({ question }: ReviewView): void {
    const buttons = question.buttons.map(({ choice, label }) => {
      const button = element('button', '', label) as HTMLButtonElement;
      button.type = 'button';
      button.addEventListener('click', (event) => {
        // Not the second half of a double click.
        if (!shown || shown.busy || event.detail > 1) return;
        send({ type: 'press', version: shown.version, choice });
      });
      return button;
    });
    leave.textContent = question.leave;
    actions.replaceChildren(...buttons, leave);
  }

  onView((view) => {
    const before = shown;
    shown = view;
    root.classList.toggle('dark', view.dark);
    const { question, position, message, busy } = view;
    if (before?.version !== view.version) {
      const isMessageOnly = question.panes.length === 0;
      root.classList.toggle('message-only', isMessageOnly);
      heading.textContent = question.heading;
      find('detail').textContent = question.detail;
      document.title = question.heading;
      // The same buttons stay, and one of them may have the focus.
      const labels = (of?: ReviewView) =>
        JSON.stringify([of?.question.buttons, of?.question.leave]);
      if (labels(before) !== labels(view)) showButtons(view);
      const focused = boxes.indexOf(document.activeElement as HTMLElement);
      showPanes(view);
      boxes[focused]?.focus({ preventScroll: true });
      spoken.textContent = '';
    }
    const { number, total: of, unit } = position;
    find('pager').hidden = of < 2;
    find('position').textContent =
      `${unit[0].toUpperCase()}${unit.slice(1)} ${number} of ${of}`;
    previous.setAttribute('aria-label', `Previous ${unit}`);
    next.setAttribute('aria-label', `Next ${unit}`);
    previous.disabled = busy || number <= 1;
    next.disabled = busy || number >= of;
    find('message').textContent = message;
    for (const button of actions.querySelectorAll('button')) {
      // Not "disabled", which would take the focus away while something is saved.
      if (button !== leave) button.setAttribute('aria-disabled', String(busy));
    }
    const isLost =
      document.activeElement === null ||
      document.activeElement === document.body;
    if (before?.step !== view.step || isLost) {
      if (before?.step !== view.step) window.scrollTo(0, 0);
      // With nothing left to read, Enter closes the window.
      const target = question.panes.length === 0 ? leave : heading;
      target.focus({ preventScroll: true });
    }
  });

  leave.addEventListener('click', () => send({ type: 'close' }));
  previous.addEventListener('click', () => send({ type: 'step', by: -1 }));
  next.addEventListener('click', () => send({ type: 'step', by: 1 }));
  find('difference-previous').addEventListener('click', () =>
    pointOut(current - 1, true),
  );
  find('difference-next').addEventListener('click', () =>
    pointOut(current + 1, true),
  );
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      send({ type: 'close' });
    } else if (event.key === 'F7') {
      event.preventDefault();
      pointOut(current + (event.shiftKey ? -1 : 1), true);
    } else if (event.key === 'Enter' && event.repeat) {
      // A key that is held down decides nothing.
      event.preventDefault();
    }
  });

  send({ type: 'ready' });
}
