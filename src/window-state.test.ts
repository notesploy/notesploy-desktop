import { describe, expect, it, vi } from 'vitest';
import {
  applyMaximized,
  createWindowStateKeeper,
  loadWindowState,
  minimumSize,
  windowBoundsOptions,
  type DisplayLike,
  type WindowEvent,
  type WindowLike,
} from './window-state';

const DISPLAYS: DisplayLike[] = [
  { workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
];
const DEFAULTS = { width: 1280, height: 800, isMaximized: false };

function saved(value: unknown): () => string {
  return () => JSON.stringify(value);
}

function load(readFile: () => string, displays = DISPLAYS) {
  return loadWindowState({ readFile, displays, defaults: DEFAULTS });
}

function fakeWindow(bounds = { x: 100, y: 120, width: 1000, height: 700 }) {
  const listeners = new Map<WindowEvent, Array<() => void>>();
  const state = { bounds, maximized: false, fullscreen: false };
  const win: WindowLike & {
    emit(event: WindowEvent): void;
    state: typeof state;
  } = {
    state,
    getNormalBounds: () => ({ ...state.bounds }),
    isMaximized: () => state.maximized,
    isFullScreen: () => state.fullscreen,
    on(event, listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return win;
    },
    emit(event) {
      for (const listener of listeners.get(event) ?? []) listener();
    },
  };
  return win;
}

/** Fake timers: callbacks run only when the test calls `runAll`. */
function fakeTimers() {
  let nextId = 1;
  const pending = new Map<number, () => void>();
  return {
    setTimeout: vi.fn((callback: () => void, _ms: number) => {
      const id = nextId++;
      pending.set(id, callback);
      return id;
    }),
    clearTimeout: vi.fn((handle: unknown) => {
      pending.delete(handle as number);
    }),
    pendingCount: () => pending.size,
    runAll() {
      const callbacks = [...pending.values()];
      pending.clear();
      for (const callback of callbacks) callback();
    },
  };
}

describe('loadWindowState', () => {
  it('returns the defaults when the file is missing', () => {
    const readFile = () => {
      throw new Error('ENOENT');
    };
    expect(load(readFile)).toEqual({
      width: 1280,
      height: 800,
      isMaximized: false,
    });
  });

  it.each([
    ['not JSON', '{"width": 1200,'],
    ['JSON null', 'null'],
    ['a JSON array', '[1, 2]'],
    ['a string width', '{"width":"1200","height":800,"isMaximized":false}'],
    ['a missing height', '{"width":1200,"isMaximized":false}'],
    ['a zero width', '{"width":0,"height":800,"isMaximized":false}'],
    [
      'a non-boolean isMaximized',
      '{"width":1200,"height":800,"isMaximized":"yes"}',
    ],
    ['a NaN-like value', '{"width":null,"height":800,"isMaximized":false}'],
  ])('returns the defaults for corrupt content: %s', (_label, text) => {
    expect(load(() => text)).toEqual(DEFAULTS);
  });

  it('keeps a valid saved state and its position on screen', () => {
    expect(
      load(
        saved({ x: 200, y: 100, width: 1400, height: 900, isMaximized: true }),
      ),
    ).toEqual({ x: 200, y: 100, width: 1400, height: 900, isMaximized: true });
  });

  it('drops x and y when the window is off screen', () => {
    expect(
      load(
        saved({
          x: 5000,
          y: 100,
          width: 1200,
          height: 800,
          isMaximized: false,
        }),
      ),
    ).toEqual({ width: 1200, height: 800, isMaximized: false });
  });

  it('drops x and y when the window is below the work area', () => {
    expect(
      load(
        saved({
          x: 100,
          y: 1040,
          width: 1200,
          height: 800,
          isMaximized: false,
        }),
      ),
    ).toEqual({ width: 1200, height: 800, isMaximized: false });
  });

  it('drops x and y when a disconnected monitor held the window', () => {
    const secondary: DisplayLike[] = [
      { workArea: { x: 1920, y: 0, width: 1920, height: 1040 } },
    ];
    expect(
      load(
        saved({
          x: -1500,
          y: 100,
          width: 1200,
          height: 800,
          isMaximized: false,
        }),
        secondary,
      ),
    ).toEqual({ width: 1200, height: 800, isMaximized: false });
  });

  it('drops x and y when no displays are reported', () => {
    expect(
      load(
        saved({ x: 100, y: 100, width: 1200, height: 800, isMaximized: false }),
        [],
      ),
    ).toEqual({ width: 1200, height: 800, isMaximized: false });
  });

  it('moves a window that is partly off screen back inside', () => {
    const size = { width: 1000, height: 700, isMaximized: false };
    expect(load(saved({ x: -400, y: 100, ...size }))).toEqual({
      x: 0,
      y: 100,
      ...size,
    });
    // Only the top strip can be seen.
    expect(load(saved({ x: 100, y: 1020, ...size }))).toEqual({
      x: 100,
      y: 340,
      ...size,
    });
  });

  it('brings the caption buttons back after the large monitor is gone', () => {
    const laptop: DisplayLike[] = [
      { workArea: { x: 0, y: 0, width: 1536, height: 816 } },
    ];
    expect(
      load(
        saved({
          x: 300,
          y: 40,
          width: 1900,
          height: 1200,
          isMaximized: false,
        }),
        laptop,
      ),
    ).toEqual({ x: 0, y: 0, width: 1536, height: 816, isMaximized: false });
  });

  it('uses the display that shows most of the window', () => {
    const two: DisplayLike[] = [
      { workArea: { x: 0, y: 0, width: 1536, height: 816 } },
      { workArea: { x: 1536, y: 0, width: 1920, height: 1040 } },
    ];
    expect(
      load(
        saved({
          x: 1400,
          y: 300,
          width: 1200,
          height: 900,
          isMaximized: false,
        }),
        two,
      ),
    ).toEqual({
      x: 1536,
      y: 140,
      width: 1200,
      height: 900,
      isMaximized: false,
    });
  });

  it('leaves a window alone that lies across two displays', () => {
    const two: DisplayLike[] = [
      { workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
      { workArea: { x: 1920, y: 0, width: 1920, height: 1040 } },
    ];
    const state = {
      x: 1500,
      y: 100,
      width: 1200,
      height: 800,
      isMaximized: false,
    };
    expect(load(saved(state), two)).toEqual(state);
  });

  it('allows for the invisible border of a window placed at the edge', () => {
    const state = {
      x: -7,
      y: 0,
      width: 974,
      height: 1047,
      isMaximized: false,
    };
    expect(load(saved(state))).toEqual(state);
  });

  it('fits the size to the primary display when the position is unknown', () => {
    const displays: DisplayLike[] = [
      { workArea: { x: 1366, y: 0, width: 3840, height: 2100 } },
      { workArea: { x: 0, y: 0, width: 1366, height: 728 } },
    ];
    const fit = (readFile: () => string) =>
      loadWindowState({ readFile, displays, primary: displays[1] });
    const size = { width: 2000, height: 1500, isMaximized: false };
    const expected = { width: 1366, height: 728, isMaximized: false };
    expect(fit(saved(size))).toEqual(expected);
    expect(fit(saved({ x: -9000, y: 0, ...size }))).toEqual(expected);
    // Nothing is stored yet.
    expect(fit(() => 'nothing')).toEqual({ ...expected, width: 1280 });
  });

  it('clamps width and height to the minimum size', () => {
    expect(
      load(
        saved({ x: 100, y: 100, width: 500, height: 300, isMaximized: false }),
      ),
    ).toEqual({ x: 100, y: 100, width: 900, height: 600, isMaximized: false });
  });

  it('clamps size even when the position is dropped', () => {
    expect(
      load(
        saved({ x: 9000, y: 100, width: 300, height: 200, isMaximized: false }),
      ),
    ).toEqual({ width: 900, height: 600, isMaximized: false });
  });
});

describe('minimumSize', () => {
  it('is smaller on a screen that has no room for the usual one', () => {
    const minimum = (width: number, height: number) =>
      minimumSize({ width, height, isMaximized: false });
    expect(minimum(1280, 800)).toEqual({ minWidth: 900, minHeight: 600 });
    expect(minimum(780, 560)).toEqual({ minWidth: 780, minHeight: 560 });
  });
});

describe('windowBoundsOptions', () => {
  it('omits position when it is unknown', () => {
    expect(
      windowBoundsOptions({ width: 1280, height: 800, isMaximized: false }),
    ).toEqual({
      width: 1280,
      height: 800,
    });
  });

  it('includes position when it is known', () => {
    expect(
      windowBoundsOptions({
        x: 4,
        y: 6,
        width: 1280,
        height: 800,
        isMaximized: false,
      }),
    ).toEqual({ x: 4, y: 6, width: 1280, height: 800 });
  });
});

describe('applyMaximized', () => {
  it('maximizes only when the saved state is maximized', () => {
    const maximize = vi.fn();
    applyMaximized(
      { maximize },
      { width: 1280, height: 800, isMaximized: false },
    );
    expect(maximize).not.toHaveBeenCalled();
    applyMaximized(
      { maximize },
      { width: 1280, height: 800, isMaximized: true },
    );
    expect(maximize).toHaveBeenCalledOnce();
  });
});

describe('createWindowStateKeeper', () => {
  it('debounces bursts of resize and move events into one write', () => {
    const timers = fakeTimers();
    const writeFile = vi.fn();
    const keeper = createWindowStateKeeper({
      writeFile,
      debounceMs: 500,
      ...timers,
    });
    const win = fakeWindow();
    keeper.track(win);

    win.state.bounds = { x: 1, y: 2, width: 1000, height: 700 };
    win.emit('resize');
    win.state.bounds = { x: 3, y: 4, width: 1010, height: 710 };
    win.emit('move');
    win.emit('resize');

    expect(writeFile).not.toHaveBeenCalled();
    expect(timers.setTimeout).toHaveBeenCalledTimes(3);
    expect(timers.setTimeout).toHaveBeenLastCalledWith(
      expect.any(Function),
      500,
    );
    expect(timers.pendingCount()).toBe(1);

    timers.runAll();
    expect(writeFile).toHaveBeenCalledOnce();
    expect(JSON.parse(writeFile.mock.calls[0][0])).toEqual({
      x: 3,
      y: 4,
      width: 1010,
      height: 710,
      isMaximized: false,
    });
  });

  it('schedules writes for maximize and unmaximize', () => {
    const timers = fakeTimers();
    const writeFile = vi.fn();
    const keeper = createWindowStateKeeper({ writeFile, ...timers });
    const win = fakeWindow();
    keeper.track(win);

    win.state.maximized = true;
    win.emit('maximize');
    timers.runAll();
    expect(JSON.parse(writeFile.mock.calls[0][0]).isMaximized).toBe(true);

    win.state.maximized = false;
    win.emit('unmaximize');
    timers.runAll();
    expect(JSON.parse(writeFile.mock.calls[1][0]).isMaximized).toBe(false);
  });

  it('flushes synchronously on close and cancels the pending write', () => {
    const timers = fakeTimers();
    const writeFile = vi.fn();
    const keeper = createWindowStateKeeper({ writeFile, ...timers });
    const win = fakeWindow();
    keeper.track(win);

    win.state.bounds = { x: 50, y: 60, width: 1100, height: 750 };
    win.emit('resize');
    expect(writeFile).not.toHaveBeenCalled();

    win.emit('close');
    expect(writeFile).toHaveBeenCalledOnce();
    expect(JSON.parse(writeFile.mock.calls[0][0])).toEqual({
      x: 50,
      y: 60,
      width: 1100,
      height: 750,
      isMaximized: false,
    });
    expect(timers.clearTimeout).toHaveBeenCalled();
    expect(timers.pendingCount()).toBe(0);
  });

  it('keeps the last windowed bounds while full screen', () => {
    const timers = fakeTimers();
    const writeFile = vi.fn();
    const keeper = createWindowStateKeeper({ writeFile, ...timers });
    const win = fakeWindow();
    keeper.track(win);

    win.state.fullscreen = true;
    win.state.bounds = { x: 0, y: 0, width: 1920, height: 1080 };
    win.emit('close');
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('keeps running when the writer throws', () => {
    const timers = fakeTimers();
    const writeFile = vi.fn(() => {
      throw new Error('EACCES');
    });
    const keeper = createWindowStateKeeper({ writeFile, ...timers });
    const win = fakeWindow();
    keeper.track(win);

    expect(() => win.emit('close')).not.toThrow();
    expect(writeFile).toHaveBeenCalledOnce();
  });

  it('returns a flush function that writes now', () => {
    const timers = fakeTimers();
    const writeFile = vi.fn();
    const keeper = createWindowStateKeeper({ writeFile, ...timers });
    const win = fakeWindow();
    const flush = keeper.track(win);

    win.emit('resize');
    flush();
    expect(writeFile).toHaveBeenCalledOnce();
    expect(timers.pendingCount()).toBe(0);
  });

  it('round-trips through loadWindowState', () => {
    const timers = fakeTimers();
    let stored = '';
    const keeper = createWindowStateKeeper({
      writeFile: (contents) => (stored = contents),
      ...timers,
    });
    const win = fakeWindow({ x: 300, y: 150, width: 1300, height: 850 });
    keeper.track(win);
    win.emit('close');

    expect(load(() => stored)).toEqual({
      x: 300,
      y: 150,
      width: 1300,
      height: 850,
      isMaximized: false,
    });
  });
});
