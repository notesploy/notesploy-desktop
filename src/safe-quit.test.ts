import { describe, expect, it, vi } from 'vitest';
import type { SaveResult } from './page-scripts';
import { createSafeQuit } from './safe-quit';

const settle = () => new Promise((resolve) => setImmediate(resolve));

function guard(result: SaveResult = 'saved', leaves = false, typed = false) {
  return {
    save: vi.fn(async () => result),
    ask: vi.fn(async () => leaves),
    release: vi.fn(),
    mayHoldText: vi.fn(() => typed),
  };
}

/** The app as Electron runs it: quitting asks first, and then closes the windows. */
function setup(...guards: ReturnType<typeof guard>[]) {
  let quitting = false;
  const app = {
    windows: 1,
    hasQuit: false,
    quit: vi.fn(() => {
      let prevented = false;
      safeQuit.beforeQuit({
        preventDefault: () => {
          prevented = true;
        },
      });
      app.hasQuit = !prevented;
    }),
  };
  const closeWindows = vi.fn();
  const cancelQuit = vi.fn(() => {
    quitting = false;
  });
  const safeQuit = createSafeQuit({
    guards: () => guards,
    hasWindows: () => app.windows > 0,
    quit: app.quit,
    closeWindows,
    markQuitting: () => {
      quitting = true;
    },
    cancelQuit,
    isQuitting: () => quitting,
  });
  return {
    app,
    safeQuit,
    closeWindows,
    cancelQuit,
    isQuitting: () => quitting,
  };
}

describe('createSafeQuit', () => {
  it('quits once every page has saved, without a question', async () => {
    const pages = [guard(), guard()];
    const { app, isQuitting } = setup(...pages);
    app.quit();
    expect(app.hasQuit).toBe(false);
    // Until then a window that is closed is only hidden, as always.
    expect(isQuitting()).toBe(false);
    await settle();
    expect(app.hasQuit).toBe(true);
    expect(isQuitting()).toBe(true);
    for (const { save, ask, release } of pages) {
      expect(save).toHaveBeenCalledTimes(1);
      expect(ask).not.toHaveBeenCalled();
      // It may have more to save by the time its window closes.
      expect(release).not.toHaveBeenCalled();
    }
  });

  it('quits at once when no window is open', () => {
    const { app } = setup();
    app.windows = 0;
    app.quit();
    expect(app.hasQuit).toBe(true);
  });

  it('does not wait twice when Quit is chosen twice', async () => {
    const page = guard();
    const { app } = setup(page);
    app.quit();
    app.quit();
    await settle();
    expect(page.save).toHaveBeenCalledTimes(1);
    expect(app.hasQuit).toBe(true);
  });

  it('asks only about a page that could not save, and stays when told to', async () => {
    const saved = guard();
    const unsaved = guard('unsaved');
    const { app, isQuitting } = setup(saved, unsaved);
    app.quit();
    await settle();
    expect(app.hasQuit).toBe(false);
    expect(isQuitting()).toBe(false);
    expect(saved.ask).not.toHaveBeenCalled();
    expect(unsaved.ask).toHaveBeenCalledTimes(1);
    // The next time everything starts from the beginning.
    unsaved.save.mockResolvedValue('saved');
    app.quit();
    expect(app.hasQuit).toBe(false);
    await settle();
    expect(app.hasQuit).toBe(true);
  });

  it('lets a page go that the user gives up, and one that hangs', async () => {
    const unsaved = guard('unsaved', true);
    const silent = guard('silent');
    const { app } = setup(unsaved, silent);
    app.quit();
    await settle();
    expect(app.hasQuit).toBe(true);
    expect(unsaved.release).toHaveBeenCalledTimes(1);
    expect(silent.release).toHaveBeenCalledTimes(1);
    expect(silent.ask).not.toHaveBeenCalled();
  });

  it('lets no page go before every question is answered', async () => {
    const first = guard('unsaved', true);
    const second = guard('unsaved');
    const { app } = setup(first, second);
    app.quit();
    await settle();
    // The user stays because of the second. The text of the first has to be asked about again.
    expect(second.ask).toHaveBeenCalledTimes(1);
    expect(app.hasQuit).toBe(false);
    expect(first.release).not.toHaveBeenCalled();
  });

  it('quits when a window disappears during its question', async () => {
    const page = guard('unsaved');
    page.ask.mockRejectedValue(new Error('Object has been destroyed'));
    const { app } = setup(page);
    app.quit();
    await settle();
    expect(app.hasQuit).toBe(true);
  });

  it('restarts for an update only after every page has saved', async () => {
    const page = guard();
    const restart = vi.fn();
    const { app, safeQuit, isQuitting } = setup(page);
    safeQuit.leaveFor(restart);
    expect(restart).not.toHaveBeenCalled();
    await settle();
    expect(page.save).toHaveBeenCalledTimes(1);
    expect(restart).toHaveBeenCalledTimes(1);
    expect(isQuitting()).toBe(true);
    // What the updater does then.
    app.quit();
    expect(app.hasQuit).toBe(true);
    expect(page.save).toHaveBeenCalledTimes(1);
  });

  it('does not restart for an update when the user stays with unsaved text', async () => {
    const restart = vi.fn();
    const { safeQuit, isQuitting } = setup(guard('unsaved'));
    safeQuit.leaveFor(restart);
    await settle();
    expect(restart).not.toHaveBeenCalled();
    expect(isQuitting()).toBe(false);
  });

  it('goes on after a page had more to save', async () => {
    const { app, safeQuit } = setup(guard());
    app.quit();
    await settle();
    app.quit.mockClear();
    safeQuit.again();
    expect(app.quit).toHaveBeenCalledTimes(1);
    expect(app.hasQuit).toBe(true);
  });

  it('starts from the beginning after somebody else stopped the quit', async () => {
    const page = guard();
    const { app, safeQuit, cancelQuit } = setup(page);
    app.quit();
    await settle();
    cancelQuit();
    expect(safeQuit.isLeaving()).toBe(false);
    app.quit();
    await settle();
    expect(page.save).toHaveBeenCalledTimes(2);
  });

  it('leaves it to the updater to close the windows, and closes them again', () => {
    const { app, safeQuit, closeWindows, isQuitting } = setup(guard());
    safeQuit.beforeUpdate();
    expect(isQuitting()).toBe(true);
    expect(safeQuit.isLeaving()).toBe(true);
    safeQuit.again();
    expect(closeWindows).toHaveBeenCalledTimes(1);
    expect(app.quit).not.toHaveBeenCalled();
  });

  describe('when Windows shuts down', () => {
    it('does not keep it waiting when nothing was typed lately', () => {
      const page = guard();
      const { safeQuit } = setup(page);
      expect(safeQuit.sessionEnding(['shutdown'])).toBe(false);
      expect(page.save).not.toHaveBeenCalled();
    });

    it('otherwise saves and quits, and every window says the same', async () => {
      const page = guard('saved', false, true);
      const { app, safeQuit } = setup(guard(), page);
      expect(safeQuit.sessionEnding(['shutdown'])).toBe(true);
      expect(safeQuit.sessionEnding(['shutdown'])).toBe(true);
      await settle();
      expect(page.save).toHaveBeenCalledTimes(1);
      expect(app.hasQuit).toBe(true);
      expect(safeQuit.sessionEnding(['shutdown'])).toBe(false);
    });

    it('at least begins the save when nothing can wait', () => {
      const page = guard('saved', false, true);
      const { app, safeQuit } = setup(page);
      expect(safeQuit.sessionEnding(['critical'])).toBe(false);
      expect(page.save).toHaveBeenCalledTimes(1);
      expect(app.quit).not.toHaveBeenCalled();
    });
  });
});
