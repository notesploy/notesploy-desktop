// Zoom levels as Electron counts them: 0 is 100%, and each whole level is 20% more or less.
const ZOOM_STEP = 0.5;
export const MIN_ZOOM_LEVEL = -4; // 48%
export const MAX_ZOOM_LEVEL = 6; // 299%
// The shell's own pages have little on them, and small windows: more would not help anyone.
export const MAX_SHELL_ZOOM_LEVEL = 3.8; // 200%

// Chromium goes from 25% to 500%. A stored level beyond that is damaged.
const LEVEL_LIMIT = 9;

export type ZoomStep = 'in' | 'out' | 'reset';

/** Main process to page: show the level. And back: what was pressed there. */
export const ZOOM_SHOWN_CHANNEL = 'notesploy:zoom-shown';
export const ZOOM_CHANNEL = 'notesploy:zoom';

export interface ZoomShown {
  percent: number;
  /** The find bar is open and covers the usual place. */
  lower: boolean;
}

// The level after one step. A page already past a limit stays where it is rather than jump back
// the wrong way. A step across 100% stops there, so that is never missed by a little.
export function nextZoomLevel(
  current: number,
  direction: 'in' | 'out',
): number {
  const next =
    direction === 'in'
      ? Math.max(current, Math.min(MAX_ZOOM_LEVEL, current + ZOOM_STEP))
      : Math.min(current, Math.max(MIN_ZOOM_LEVEL, current - ZOOM_STEP));
  return current * next < 0 ? 0 : next;
}

export const zoomPercent = (level: number): number =>
  Math.round(1.2 ** level * 100);

export function parseZoomStep(value: unknown): ZoomStep | undefined {
  return value === 'in' || value === 'out' || value === 'reset'
    ? value
    : undefined;
}

export interface ZoomContents {
  getURL(): string;
  getZoomLevel(): number;
  setZoomLevel(level: number): void;
  setZoomMode(mode: 'default' | 'isolated'): void;
  send(channel: string, value: ZoomShown): void;
}

export interface ZoomOptions {
  // Reads the stored level. May throw when nothing was stored yet.
  read(): string;
  write(text: string): void;
}

/**
 * The one way to change the zoom, for the wheel, the keys, the menu, the find bar and the bubble.
 * Chromium keeps a level for each address, so all windows with Notesploy's pages share theirs.
 * The shell's own pages have no lasting address, and are given that level when they open.
 */
export function createZoom({ read, write }: ZoomOptions) {
  let known: number | undefined;

  /** The level this person reads Notesploy at. */
  function level(): number {
    if (known === undefined) {
      let stored = 0;
      try {
        stored = Number(read());
      } catch {
        // Nothing stored yet.
      }
      known = Math.abs(stored) <= LEVEL_LIMIT ? stored : 0;
    }
    return known;
  }

  function remember(contents: ZoomContents): void {
    const current = contents.getZoomLevel();
    if (current === level()) return;
    known = current;
    write(String(current));
  }

  const isShellPage = (contents: ZoomContents) =>
    contents.getURL().startsWith('data:');

  // Otherwise Chromium would store the level under the page's address, and with a data: page that
  // is all of its text.
  const isolate = (contents: ZoomContents) => contents.setZoomMode('isolated');

  return {
    /** What the person has chosen, for something that has to be as large. 1 is 100%. */
    factor: () => 1.2 ** level(),

    /** Call when a window shows another page. */
    pageShown(contents: ZoomContents): void {
      if (isShellPage(contents)) {
        isolate(contents);
        contents.setZoomLevel(Math.min(level(), MAX_SHELL_ZOOM_LEVEL));
        return;
      }
      contents.setZoomMode('default');
      remember(contents);
    },

    step(contents: ZoomContents, step: ZoomStep, lower = false): void {
      if (isShellPage(contents)) isolate(contents);
      const next =
        step === 'reset' ? 0 : nextZoomLevel(contents.getZoomLevel(), step);
      contents.setZoomLevel(next);
      if (!isShellPage(contents)) remember(contents);
      contents.send(ZOOM_SHOWN_CHANNEL, { percent: zoomPercent(next), lower });
    },
  };
}

export type Zoom = ReturnType<typeof createZoom>;
