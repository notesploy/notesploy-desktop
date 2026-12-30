import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SaveResult } from './page-scripts';
import {
  closeEvenIfHung,
  createUnsavedGuard,
  HUNG_AFTER_MS,
  TYPED_LATELY_MS,
} from './unsaved-guard';

const settle = () => vi.advanceTimersByTimeAsync(0);

/** A window whose page has text that is not saved, as Electron would treat it. */
function setup() {
  const page = new EventEmitter();
  const state = { unsaved: true, open: true, left: 0 };
  /** Asks the page whether it can be left. True when it goes. */
  const unload = () => {
    let leave = !state.unsaved;
    if (!leave) {
      page.emit('will-prevent-unload', {
        preventDefault: () => {
          leave = true;
        },
      });
    }
    if (leave) state.left++;
    return leave;
  };
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: () => !state.open,
    close: vi.fn((isKept = false) => {
      window.emit('close', { defaultPrevented: isKept });
      if (!isKept && unload()) state.open = false;
    }),
    destroy: vi.fn(() => {
      state.open = false;
    }),
  });
  const deps = {
    window,
    page,
    save: vi.fn(async (): Promise<SaveResult> => {
      state.unsaved = false;
      return 'saved';
    }),
    ask: vi.fn(async () => false),
    loading: vi.fn((): (() => void) | undefined => undefined),
    leaveAgain: vi.fn(() => {
      unload();
    }),
    quit: {
      isLeaving: vi.fn(() => false),
      again: vi.fn(),
      stay: vi.fn(),
    },
    now: () => Date.now(),
    setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms),
  };
  return { ...deps, state, unload, guard: createUnsavedGuard(deps) };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('createUnsavedGuard', () => {
  it('saves first and then closes the window, without a question', async () => {
    const { window, save, ask, state } = setup();
    window.close();
    expect(state.open).toBe(true);
    await settle();
    expect(state.open).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
    expect(ask).not.toHaveBeenCalled();
  });

  it('starts the load again that the app was waiting for', async () => {
    const { loading, unload, leaveAgain, state } = setup();
    const load = vi.fn(() => void unload());
    loading.mockImplementation(() => load);
    load();
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    expect(state.left).toBe(1);
    expect(leaveAgain).not.toHaveBeenCalled();
  });

  it('repeats a reload', async () => {
    const { guard, unload, state } = setup();
    const reload = vi.fn(() => void unload());
    guard.leave(reload);
    await settle();
    expect(reload).toHaveBeenCalledTimes(2);
    expect(state.left).toBe(1);
  });

  it('has the page itself follow its own link', async () => {
    const { unload, leaveAgain, state } = setup();
    unload();
    await settle();
    expect(leaveAgain).toHaveBeenCalledTimes(1);
    expect(state.left).toBe(1);
  });

  it('does not repeat something from the page before', async () => {
    const { guard, page, state, unload, leaveAgain } = setup();
    state.unsaved = false;
    const back = vi.fn(() => void unload());
    guard.leave(back);
    // Back and forward inside the web app do not load a new document.
    page.emit('did-navigate-in-page');
    state.unsaved = true;
    unload();
    await settle();
    expect(back).toHaveBeenCalledTimes(1);
    expect(leaveAgain).toHaveBeenCalledTimes(1);
  });

  it('does what was asked for last', async () => {
    const { guard, window, unload, save, state } = setup();
    const reload = vi.fn(() => void unload());
    guard.leave(reload);
    window.close();
    await settle();
    expect(save).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(state.open).toBe(false);
  });

  it('knows a window that was only hidden from one that closes', async () => {
    const { window, unload, leaveAgain, state } = setup();
    window.close(true);
    unload();
    await settle();
    expect(leaveAgain).toHaveBeenCalledTimes(1);
    expect(state.open).toBe(true);
  });

  it('quits again while the app quits', async () => {
    const { window, quit } = setup();
    quit.isLeaving.mockReturnValue(true);
    window.close();
    await settle();
    expect(quit.again).toHaveBeenCalledTimes(1);
  });

  describe('when the text cannot be saved', () => {
    const failing = () => {
      const world = setup();
      world.save.mockResolvedValue('unsaved');
      return world;
    };

    it('asks, and stays if the user wants that', async () => {
      const { window, ask, quit, state } = failing();
      window.close();
      await settle();
      expect(ask).toHaveBeenCalledTimes(1);
      expect(quit.stay).toHaveBeenCalledTimes(1);
      expect(state.open).toBe(true);
    });

    it('leaves if the user wants that', async () => {
      const { window, ask, state } = failing();
      ask.mockResolvedValue(true);
      window.close();
      await settle();
      expect(state.open).toBe(false);
      expect(ask).toHaveBeenCalledTimes(1);
    });

    it('asks again on the next page', async () => {
      const { ask, page, unload } = failing();
      ask.mockResolvedValue(true);
      unload();
      await settle();
      page.emit('did-navigate');
      expect(unload()).toBe(false);
      await settle();
      expect(ask).toHaveBeenCalledTimes(2);
    });

    it('asks one question at a time', async () => {
      const { window, ask, guard } = failing();
      window.close();
      await settle();
      ask.mockClear();
      let answer = (_leave: boolean) => {};
      ask.mockImplementation(
        () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      );
      window.close();
      await settle();
      window.close();
      const other = guard.ask();
      await settle();
      expect(ask).toHaveBeenCalledTimes(1);
      answer(false);
      expect(await other).toBe(false);
    });
  });

  it('leaves a page that hangs', async () => {
    const { window, save, ask, state } = setup();
    save.mockResolvedValue('silent');
    window.close();
    await settle();
    expect(state.open).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });

  it('saves again what was typed meanwhile', async () => {
    const { window, save, state } = setup();
    save.mockResolvedValueOnce('saved');
    window.close();
    await settle();
    expect(save).toHaveBeenCalledTimes(2);
    expect(state.open).toBe(false);
  });

  it('asks about a page that says "saved" and still refuses', async () => {
    const { window, save, ask } = setup();
    save.mockResolvedValue('saved');
    window.close();
    await settle();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(save.mock.calls.length).toBeLessThan(6);
  });

  it('remembers for a minute that something was typed', async () => {
    const { guard, page } = setup();
    expect(guard.mayHoldText()).toBe(false);
    page.emit('before-input-event', {}, { type: 'keyUp' });
    expect(guard.mayHoldText()).toBe(false);
    page.emit('before-input-event', {}, { type: 'keyDown' });
    expect(guard.mayHoldText()).toBe(true);
    await vi.advanceTimersByTimeAsync(TYPED_LATELY_MS);
    expect(guard.mayHoldText()).toBe(false);
    page.emit('before-input-event', {}, { type: 'keyDown' });
    page.emit('did-navigate');
    expect(guard.mayHoldText()).toBe(false);
  });

  it('knows for longer that the page could not save', async () => {
    const { guard, page, save } = setup();
    save.mockResolvedValue('unsaved');
    page.emit('before-input-event', {}, { type: 'keyDown' });
    await vi.advanceTimersByTimeAsync(TYPED_LATELY_MS / 2);
    page.emit('before-input-event', {}, { type: 'keyDown' });
    await vi.advanceTimersByTimeAsync(TYPED_LATELY_MS / 2);
    // Still typing.
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(TYPED_LATELY_MS / 2);
    expect(save).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10 * TYPED_LATELY_MS);
    expect(save).toHaveBeenCalledTimes(1);
    expect(guard.mayHoldText()).toBe(true);
    save.mockResolvedValue('saved');
    await guard.save();
    expect(guard.mayHoldText()).toBe(false);
  });

  it('counts while its question is open', async () => {
    const { guard, ask } = setup();
    let answer: (leave: boolean) => void = () => {};
    ask.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const asked = guard.ask();
    expect(guard.mayHoldText()).toBe(true);
    answer(true);
    await asked;
    expect(guard.mayHoldText()).toBe(false);
  });

  it('does not ask a window that has gone', async () => {
    const { page, save, state } = setup();
    page.emit('before-input-event', {}, { type: 'keyDown' });
    state.open = false;
    await vi.advanceTimersByTimeAsync(2 * TYPED_LATELY_MS);
    expect(save).not.toHaveBeenCalled();
  });
});

describe('closeEvenIfHung', () => {
  const watch = () => {
    const window = Object.assign(new EventEmitter(), {
      isDestroyed: vi.fn(() => false),
      close: vi.fn(),
      destroy: vi.fn(),
    });
    const page = new EventEmitter();
    closeEvenIfHung({ window, page }, setTimeout);
    return { window, page };
  };

  it('closes the window of a page that does not answer', () => {
    const { window } = watch();
    window.emit('close', { defaultPrevented: false });
    vi.advanceTimersByTime(HUNG_AFTER_MS - 1);
    expect(window.destroy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(window.destroy).toHaveBeenCalledTimes(1);
  });

  it('leaves alone a page that refused, and a window that is only hidden', () => {
    const { window, page } = watch();
    window.emit('close', { defaultPrevented: false });
    page.emit('will-prevent-unload');
    window.emit('close', { defaultPrevented: true });
    vi.advanceTimersByTime(HUNG_AFTER_MS);
    expect(window.destroy).not.toHaveBeenCalled();
  });

  it('counts from the last time it was asked', () => {
    const { window, page } = watch();
    window.emit('close', { defaultPrevented: false });
    vi.advanceTimersByTime(1_000);
    page.emit('will-prevent-unload');
    window.emit('close', { defaultPrevented: false });
    vi.advanceTimersByTime(HUNG_AFTER_MS - 1);
    expect(window.destroy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(window.destroy).toHaveBeenCalledTimes(1);
  });
});
