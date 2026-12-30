import type { ZoomShown, ZoomStep } from './zoom';

// The small note that says how large the page is, for a moment after the zoom has changed. As in
// a browser, it also takes the next step. The preload draws it, like the status pill.

export const BUBBLE_MS = 2_000;

// Below the title strip, where the status pill is, or below the find bar while that is open.
const TOP = 48;
const TOP_WITH_FIND_BAR = 104;

/** Where the note goes and how large it is drawn. It is the same size on screen at every zoom. */
export function bubblePlace({ percent, lower }: ZoomShown) {
  return { top: lower ? TOP_WITH_FIND_BAR : TOP, zoom: 100 / percent };
}

const STYLES = `
  :host { all: initial; }
  div {
    position: fixed;
    left: 50%;
    transform: translateX(-50%);
    z-index: 2147483001;
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 4px 4px 4px 14px;
    border: 1px solid #e2dbee;
    border-radius: 10px;
    background: #ffffff;
    color: #17121f;
    box-shadow: 0 2px 8px rgb(23 18 31 / 14%);
    font: 500 13px/18px 'Figtree Variable', system-ui, -apple-system, 'Segoe UI', sans-serif;
    white-space: nowrap;
    user-select: none;
    cursor: default;
    app-region: no-drag;
  }
  span { min-width: 40px; margin-right: 6px; font-variant-numeric: tabular-nums; }
  button {
    min-width: 30px;
    height: 30px;
    padding: 0 10px;
    border: 0;
    border-radius: 7px;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: default;
  }
  button:hover { background: #eee8fb; }
  button:focus-visible { outline: 2px solid #623cad; outline-offset: -2px; }
  .dark { border-color: #423450; background: #231b2d; color: #f3edf9; box-shadow: 0 2px 8px rgb(0 0 0 / 40%); }
  .dark button:hover { background: #342747; }
  .dark button:focus-visible { outline-color: #b79af5; }
  @media print { div { display: none; } }
`;

/** Draws the note in the page. Runs in the preload's own world. */
export function createZoomBubble(onStep: (step: ZoomStep) => void) {
  let host: HTMLElement | undefined;
  let card: HTMLElement | undefined;
  let label: HTMLElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function button(step: ZoomStep, text: string, name: string) {
    const made = document.createElement('button');
    made.type = 'button';
    made.textContent = text;
    made.setAttribute('aria-label', name);
    made.addEventListener('click', () => onStep(step));
    return made;
  }

  // It stays while someone points at it or has moved into it with the keyboard.
  const isUsed = () => card?.matches(':hover, :focus-within') === true;

  function hideLater() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (isUsed()) hideLater();
      else host?.remove();
    }, BUBBLE_MS);
  }

  function build() {
    host = document.createElement('notesploy-zoom');
    const root = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLES);
    root.adoptedStyleSheets = [sheet];
    card = document.createElement('div');
    label = document.createElement('span');
    label.setAttribute('role', 'status');
    card.append(
      label,
      button('out', '−', 'Zoom out'),
      button('in', '+', 'Zoom in'),
      button('reset', 'Reset', 'Reset zoom'),
    );
    // A click here must not take the focus from what someone is writing, or close a dialog of the
    // page that closes when something beside it is clicked.
    card.addEventListener('mousedown', (event) => event.preventDefault());
    host.addEventListener('pointerdown', (event) => event.stopPropagation());
    root.append(card);
  }

  return {
    show(shown: ZoomShown): void {
      if (!host) build();
      if (!host || !card || !label) return;
      const { top, zoom } = bubblePlace(shown);
      card.style.top = `${top}px`;
      card.style.setProperty('zoom', String(zoom));
      const dark = document.documentElement.classList.contains('dark');
      card.className = dark ? 'dark' : '';
      if (!host.isConnected) document.documentElement.append(host);
      label.textContent = `${shown.percent}%`;
      hideLater();
    },
  };
}
