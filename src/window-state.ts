export const MIN_WIDTH = 900;
export const MIN_HEIGHT = 600;
// Windows counts an invisible border around a window that is placed at an edge.
const INVISIBLE_BORDER = 8;
const DEFAULT_DEBOUNCE_MS = 500;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  isMaximized: boolean;
}

export interface DisplayLike {
  workArea: Rect;
}

export const DEFAULT_WINDOW_STATE: WindowState = {
  width: 1280,
  height: 800,
  isMaximized: false,
};

export interface LoadWindowStateOptions {
  /** Reads the saved JSON text. Throws when the file is missing. */
  readFile: () => string;
  displays: readonly DisplayLike[];
  /** Where a window goes that no display shows any more. Defaults to the first one. */
  primary?: DisplayLike;
  defaults?: WindowState;
}

export type WindowEvent =
  | 'resize'
  | 'move'
  | 'maximize'
  | 'unmaximize'
  | 'close';

export interface WindowLike {
  getNormalBounds(): Rect;
  isMaximized(): boolean;
  isFullScreen(): boolean;
  on(event: WindowEvent, listener: () => void): unknown;
}

export interface WindowStateKeeperOptions {
  /** Receives the JSON text to store. The caller binds the userData path. */
  writeFile: (contents: string) => void;
  debounceMs?: number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface WindowStateKeeper {
  /** Starts tracking a window. Returns a function that writes its state now. */
  track(win: WindowLike): () => void;
}

export interface MaximizableWindow {
  maximize(): void;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Returns null for anything that is not a well-formed saved state. */
export function parseWindowState(raw: string): WindowState | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(data)) return null;
  const { x, y, width, height, isMaximized } = data;
  if (
    !isFiniteNumber(width) ||
    !isFiniteNumber(height) ||
    width <= 0 ||
    height <= 0 ||
    typeof isMaximized !== 'boolean'
  ) {
    return null;
  }
  const state: WindowState = {
    width: Math.round(width),
    height: Math.round(height),
    isMaximized,
  };
  if (isFiniteNumber(x) && isFiniteNumber(y)) {
    state.x = Math.round(x);
    state.y = Math.round(y);
  }
  return state;
}

function overlapArea(a: Rect, b: Rect): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

/** True when the connected displays together show the whole window, on one of them or across two. */
function isFullyVisible(rect: Rect, displays: readonly DisplayLike[]): boolean {
  const inner: Rect = {
    x: rect.x + INVISIBLE_BORDER,
    y: rect.y,
    width: rect.width - 2 * INVISIBLE_BORDER,
    height: rect.height - INVISIBLE_BORDER,
  };
  const visible = displays.reduce(
    (sum, { workArea }) => sum + overlapArea(inner, workArea),
    0,
  );
  return visible >= inner.width * inner.height;
}

/** The display that shows most of the window, or undefined when none shows any of it. */
function displayUnder(
  rect: Rect,
  displays: readonly DisplayLike[],
): DisplayLike | undefined {
  let best: DisplayLike | undefined;
  let bestArea = 0;
  for (const display of displays) {
    const area = overlapArea(rect, display.workArea);
    if (area <= bestArea) continue;
    best = display;
    bestArea = area;
  }
  return best;
}

const between = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(high, value));

/** The state with a size that fits the display. The position is the caller's. */
function fitSize(state: WindowState, display?: DisplayLike): WindowState {
  if (!display) return state;
  const { width, height } = display.workArea;
  return {
    ...state,
    width: Math.min(state.width, width),
    height: Math.min(state.height, height),
  };
}

/**
 * Reads the saved state. Missing or corrupt files give the defaults.
 * The window always opens where all of it can be seen: the caption buttons are at its right edge,
 * and without them it can be neither moved nor closed. A position on a display that is gone is
 * dropped, so Electron centers the window.
 */
export function loadWindowState({
  readFile,
  displays,
  primary = displays[0],
  defaults = DEFAULT_WINDOW_STATE,
}: LoadWindowStateOptions): WindowState {
  let saved: WindowState | null;
  try {
    saved = parseWindowState(readFile());
  } catch {
    saved = null;
  }
  if (!saved) return fitSize({ ...defaults }, primary);

  const state: WindowState = {
    width: Math.max(MIN_WIDTH, saved.width),
    height: Math.max(MIN_HEIGHT, saved.height),
    isMaximized: saved.isMaximized,
  };
  if (saved.x === undefined || saved.y === undefined) {
    return fitSize(state, primary);
  }

  const rect: Rect = {
    x: saved.x,
    y: saved.y,
    width: state.width,
    height: state.height,
  };
  if (isFullyVisible(rect, displays)) return { ...state, x: rect.x, y: rect.y };
  const display = displayUnder(rect, displays);
  if (!display) return fitSize(state, primary);
  const fitted = fitSize(state, display);
  const { workArea } = display;
  fitted.x = between(
    rect.x,
    workArea.x,
    workArea.x + workArea.width - fitted.width,
  );
  fitted.y = between(
    rect.y,
    workArea.y,
    workArea.y + workArea.height - fitted.height,
  );
  return fitted;
}

/** The smallest size, which is smaller than usual on a screen that has no room for it. */
export function minimumSize(state: WindowState): {
  minWidth: number;
  minHeight: number;
} {
  return {
    minWidth: Math.min(MIN_WIDTH, state.width),
    minHeight: Math.min(MIN_HEIGHT, state.height),
  };
}

/** Options for `new BrowserWindow(...)`, without position when unset. */
export function windowBoundsOptions(state: WindowState): Partial<Rect> {
  const options: Partial<Rect> = { width: state.width, height: state.height };
  if (state.x !== undefined && state.y !== undefined) {
    options.x = state.x;
    options.y = state.y;
  }
  return options;
}

export function applyMaximized(
  win: MaximizableWindow,
  state: WindowState,
): void {
  if (state.isMaximized) win.maximize();
}

export function createWindowStateKeeper({
  writeFile,
  debounceMs = DEFAULT_DEBOUNCE_MS,
  setTimeout,
  clearTimeout,
}: WindowStateKeeperOptions): WindowStateKeeper {
  return {
    track(win) {
      let latest: WindowState | null = null;
      let timer: unknown = null;

      // Fullscreen is not a window size worth keeping, so keep the last windowed state.
      function capture(): WindowState | null {
        if (!win.isFullScreen()) {
          const { x, y, width, height } = win.getNormalBounds();
          latest = { x, y, width, height, isMaximized: win.isMaximized() };
        }
        return latest;
      }

      function cancel() {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
      }

      function write() {
        const state = capture();
        if (!state) return;
        try {
          writeFile(JSON.stringify(state));
        } catch {
          // Saving window position is best effort; never crash the app over it.
        }
      }

      function schedule() {
        cancel();
        timer = setTimeout(() => {
          timer = null;
          write();
        }, debounceMs);
      }

      for (const event of [
        'resize',
        'move',
        'maximize',
        'unmaximize',
      ] as const) {
        win.on(event, schedule);
      }
      win.on('close', () => {
        cancel();
        write();
      });

      return () => {
        cancel();
        write();
      };
    },
  };
}
