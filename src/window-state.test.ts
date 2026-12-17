import { describe, expect, it, vi } from 'vitest';
import {
  applyMaximized,
  createWindowStateKeeper,
  loadWindowState,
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

  it('keeps x and y when at least half the window is on screen', () => {
    // 600 of 1000 px visible: 60 percent.
    expect(
      load(
        saved({
          x: -400,
          y: 100,
          width: 1000,
          height: 700,
          isMaximized: false,
        }),
      ),
    ).toEqual({
      x: -400,
      y: 100,
      width: 1000,
      height: 700,
      isMaximized: false,
    });
  });

  it('keeps x and y when only the top title strip is on screen', () => {
    // Window starts 20 px above the bottom edge: the strip is visible, the body is not.
    expect(
      load(
        saved({
          x: 100,
          y: 1020,
          width: 1000,
          height: 700,
          isMaximized: false,
        }),
      ),
    ).toEqual({
      x: 100,
      y: 1020,
      width: 1000,
      height: 700,
      isMaximized: false,
    });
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
    const win = fakeWindow({ x: 300, y: 200, width: 1300, height: 850 });
    keeper.track(win);
    win.emit('close');

    expect(load(() => stored)).toEqual({
      x: 300,
      y: 200,
      width: 1300,
      height: 850,
      isMaximized: false,
    });
  });
});
