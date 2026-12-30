import type { Rect } from './window-state';

// Electron-free parts of the windows beside the main one. A link that asks for a window of its own
// opens in such a reading window, so the page it was on keeps its place.

export const MAX_READING_WINDOWS = 8;
export const READING_MIN_WIDTH = 480;
export const READING_MIN_HEIGHT = 400;
const OFFSET = 32;
// Closer than this, one window hides the other.
const TOO_CLOSE = 12;

const between = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(value, high));

/**
 * A place for a new window: as large as the one it was opened from, a little to the side of it and
 * of every other window, and all of it on the screen.
 */
export function placeBeside(
  opener: Rect,
  others: readonly Rect[],
  workArea: Rect,
): Rect {
  // A little smaller than the screen, or there would be no room for the offset.
  const width = Math.min(opener.width, workArea.width - 2 * OFFSET);
  const height = Math.min(opener.height, workArea.height - 2 * OFFSET);
  const place = (steps: number): Rect => ({
    x: between(
      opener.x + steps * OFFSET,
      workArea.x,
      workArea.x + workArea.width - width,
    ),
    y: between(
      opener.y + steps * OFFSET,
      workArea.y,
      workArea.y + workArea.height - height,
    ),
    width,
    height,
  });
  const isTaken = ({ x, y }: Rect) =>
    [opener, ...others].some(
      (other) =>
        Math.abs(other.x - x) < TOO_CLOSE && Math.abs(other.y - y) < TOO_CLOSE,
    );
  const steps = Array.from(
    { length: MAX_READING_WINDOWS + 1 },
    (_, i) => i + 1,
  );
  const places = [...steps, ...steps.map((step) => -step)].map(place);
  return places.find((one) => !isTaken(one)) ?? places[0];
}

/** Whether two addresses are the same page. They may differ in where on it they point. */
export function isSamePage(one: string, other: string): boolean {
  return one.split('#')[0] === other.split('#')[0];
}

export const REFRESH_OTHERS_MS = 1_500;
/** A page may change something by itself when it reads its data again. */
const OWN_ECHO_MS = 5_000;

export interface RefreshOthersDeps<W> {
  /** All windows that show Notesploy's pages. */
  windows(): readonly W[];
  isFocused(window: W): boolean;
  refresh(window: W): void;
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
}

/**
 * What is saved in one window is out of date in the others. They read their data again once the
 * typing pauses, and at once when the user turns to them.
 */
export function createRefreshOthers<W extends object>({
  windows,
  isFocused,
  refresh,
  now,
  setTimeout,
  clearTimeout,
}: RefreshOthersDeps<W>) {
  const old = new Set<W>();
  const refreshedAt = new WeakMap<W, number>();
  let timer: unknown;

  function refreshNow(window: W): void {
    if (!old.delete(window) || !windows().includes(window)) return;
    refreshedAt.set(window, now());
    refresh(window);
  }

  return {
    /** Something was changed. Left out, any window may have done it. */
    changed(by?: W): void {
      const all = windows();
      if (all.length < 2) return;
      // Two windows must not keep each other busy for ever.
      const isEcho =
        by !== undefined &&
        !isFocused(by) &&
        now() - (refreshedAt.get(by) ?? -Infinity) < OWN_ECHO_MS;
      if (isEcho) return;
      for (const window of all) if (window !== by) old.add(window);
      clearTimeout(timer);
      timer = setTimeout(() => {
        for (const window of old) refreshNow(window);
      }, REFRESH_OTHERS_MS);
    },
    focused: refreshNow,
  };
}
