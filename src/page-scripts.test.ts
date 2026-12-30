import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  IS_WEB_APP,
  LEAVE_WITHIN_MS,
  navigateScript,
  NOTHING_TYPED,
  refreshAfterEditingScript,
  refreshScript,
  runInPage,
  saveInPage,
} from './page-scripts';

/** A page of the web app with a note editor, and the scripts run in it as Electron would. */
function page(router?: object) {
  const events: string[] = [];
  const editor = {
    isOpen: false,
    /** How many more saves it takes until everything is saved. */
    unsaved: 0,
    save: () => {},
    blur: vi.fn(),
  };
  const window = {
    __reactRouterDataRouter: router,
    dispatchEvent(event: Event) {
      events.push(event.type);
      if (event.type !== 'beforeunload' || editor.unsaved === 0) return true;
      editor.unsaved--;
      editor.save();
      return false;
    },
  };
  const list = { isLong: false };
  const document = {
    querySelector: (selector: string) =>
      (selector === '[data-loses-pages]' ? list.isLong : editor.isOpen)
        ? {}
        : null,
    querySelectorAll: () => [] as object[],
    activeElement: { blur: editor.blur },
  };
  return {
    window,
    document,
    editor,
    list,
    events,
    executeJavaScript: async (code: string): Promise<unknown> =>
      new Function('window', 'document', `return ${code}`)(window, document),
  };
}

const ready = (methods: object) => ({
  state: { initialized: true, fetchers: new Map<string, { state: string }>() },
  ...methods,
});

describe('page scripts', () => {
  afterEach(() => vi.useRealTimers());

  it('opens a path exactly as given, whatever is in it', async () => {
    const navigate = vi.fn(async () => {});
    const path = '/library?q=`${1}`"\'</script>\u2028';
    const target = page(ready({ navigate }));
    expect(await runInPage(target, navigateScript(path))).toBe(true);
    expect(navigate).toHaveBeenCalledWith(path);
  });

  it('waits for the router of a page that is still starting', async () => {
    const revalidate = vi.fn(async () => {});
    const target = page();
    const result = runInPage(target, refreshScript());
    setTimeout(() => {
      target.window.__reactRouterDataRouter = ready({ revalidate });
    }, 40);
    expect(await result).toBe(true);
    expect(revalidate).toHaveBeenCalledTimes(1);
  });

  describe('leaving a note', () => {
    const setup = () => {
      const navigate = vi.fn(async () => {});
      const router = ready({ navigate });
      const target = page(router);
      target.editor.isOpen = true;
      return { navigate, router, target };
    };
    const go = navigateScript('/library/t/2');

    it('waits until the last words are saved', async () => {
      const { navigate, router, target } = setup();
      const { fetchers } = router.state;
      target.editor.unsaved = 1;
      target.editor.save = () => {
        fetchers.set('save', { state: 'submitting' });
        setTimeout(() => fetchers.set('save', { state: 'idle' }), 150);
      };
      const opened = runInPage(target, go);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(target.editor.blur).toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
      expect(await opened).toBe(true);
      expect(navigate).toHaveBeenCalledTimes(1);
    });

    it('stays when they cannot be saved, and does not ask for ever', async () => {
      const { navigate, target } = setup();
      target.editor.unsaved = Infinity;
      expect(await runInPage(target, go)).toBe(false);
      expect(navigate).not.toHaveBeenCalled();
      // Every question makes the editor save again.
      expect(target.events.length).toBeLessThan(6);
    });
  });

  describe('saving before the page goes', () => {
    it('answers at once when there is nothing to save', async () => {
      const target = page(ready({}));
      expect(await saveInPage(target)).toBe('saved');
      expect(target.events).toEqual(['beforeunload']);
    });

    it('waits until the last words are saved', async () => {
      const router = ready({});
      const target = page(router);
      target.editor.unsaved = 1;
      target.editor.save = () => {
        router.state.fetchers.set('save', { state: 'submitting' });
        setTimeout(
          () => router.state.fetchers.set('save', { state: 'idle' }),
          150,
        );
      };
      const before = Date.now();
      expect(await saveInPage(target)).toBe('saved');
      expect(Date.now() - before).toBeGreaterThanOrEqual(140);
    });

    it('does not wait for a save that will not come', async () => {
      const target = page(ready({}));
      target.editor.unsaved = Infinity;
      expect(await saveInPage(target)).toBe('unsaved');
    });

    it('gives up on a slow save within three seconds', async () => {
      vi.useFakeTimers();
      const router = ready({});
      router.state.fetchers.set('save', { state: 'submitting' });
      const target = page(router);
      target.editor.unsaved = Infinity;
      const result = saveInPage(target);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(await result).toBe('unsaved');
    });

    it('has the answer of a hidden page in time, whose clock ticks once a second', async () => {
      vi.useFakeTimers();
      const real = setTimeout;
      vi.stubGlobal('setTimeout', (run: () => void, ms = 0) =>
        // Only what the page waits for. The limit of the app is a round number of seconds, too.
        real(run, ms >= LEAVE_WITHIN_MS ? ms : Math.ceil(ms / 1_000) * 1_000),
      );
      const router = ready({});
      router.state.fetchers.set('save', { state: 'submitting' });
      const target = page(router);
      target.editor.unsaved = Infinity;
      const result = saveInPage(target);
      await vi.advanceTimersByTimeAsync(LEAVE_WITHIN_MS);
      vi.unstubAllGlobals();
      expect(await result).toBe('unsaved');
    });

    it('cannot save a page that is not the web app’s', async () => {
      const target = page();
      expect(await saveInPage(target)).toBe('saved');
      target.editor.unsaved = Infinity;
      expect(await saveInPage(target)).toBe('unsaved');
    });

    it('waits no longer than that for a page that hangs', async () => {
      vi.useFakeTimers();
      const result = saveInPage({
        executeJavaScript: () => new Promise(() => {}),
      });
      await vi.advanceTimersByTimeAsync(LEAVE_WITHIN_MS);
      expect(await result).toBe('silent');
    });

    it('takes a page that is gone for silent', async () => {
      const gone = {
        executeJavaScript: () => Promise.reject(new Error('gone')),
      };
      expect(await saveInPage(gone)).toBe('silent');
    });
  });

  describe('refreshing', () => {
    const setup = () => {
      const revalidate = vi.fn(async () => {});
      return { revalidate, target: page(ready({ revalidate })) };
    };

    it('tells the web app first that its pages in memory are old', async () => {
      const { revalidate, target } = setup();
      revalidate.mockImplementation(async () => {
        target.events.push('read');
      });
      expect(await runInPage(target, refreshScript())).toBe(true);
      expect(target.events).toEqual(['beforeunload', 'focus', 'read']);
    });

    it('can leave a list alone that the user has scrolled far into', async () => {
      const { revalidate, target } = setup();
      const script = refreshScript({ keepsLists: true });
      target.list.isLong = true;
      expect(await runInPage(target, script)).toBe(true);
      expect(revalidate).not.toHaveBeenCalled();
      // The web app still hears that it is out of date.
      expect(target.events).toContain('focus');
      await runInPage(target, refreshScript());
      expect(revalidate).toHaveBeenCalledTimes(1);

      target.list.isLong = false;
      await runInPage(target, script);
      expect(revalidate).toHaveBeenCalledTimes(2);
    });

    it('is made again when the editor was opened while the data was on its way', async () => {
      vi.useFakeTimers();
      const { revalidate, target } = setup();
      revalidate.mockImplementationOnce(async () => {
        target.editor.isOpen = true;
      });
      expect(await runInPage(target, refreshScript())).toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(revalidate).toHaveBeenCalledTimes(1);
      target.editor.isOpen = false;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(revalidate).toHaveBeenCalledTimes(2);
    });

    it('can be left for the end of an edit, and only for that', async () => {
      vi.useFakeTimers();
      const { revalidate, target } = setup();
      expect(await runInPage(target, refreshAfterEditingScript())).toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(revalidate).not.toHaveBeenCalled();
      target.editor.isOpen = true;
      expect(await runInPage(target, refreshAfterEditingScript())).toBe(true);
      target.editor.isOpen = false;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(revalidate).toHaveBeenCalledTimes(1);
      // The pages in memory are old by then, too.
      expect(target.events).toContain('focus');
    });

    it('lets a save that failed be made again', async () => {
      const { revalidate, target } = setup();
      target.editor.unsaved = 1;
      expect(await runInPage(target, refreshScript())).toBe(true);
      expect(target.editor.unsaved).toBe(0);
      expect(revalidate).toHaveBeenCalledTimes(1);
    });

    it('waits with it while a note is being edited', async () => {
      vi.useFakeTimers();
      const { revalidate, target } = setup();
      target.editor.isOpen = true;
      for (let time = 0; time < 3; time++) {
        expect(await runInPage(target, refreshScript())).toBe(true);
      }
      await vi.advanceTimersByTimeAsync(60_000);
      expect(revalidate).not.toHaveBeenCalled();
      target.editor.isOpen = false;
      await vi.advanceTimersByTimeAsync(1_000);
      // Once, however often it was asked for.
      expect(revalidate).toHaveBeenCalledTimes(1);
    });
  });

  it('knows whether something has been typed', async () => {
    const target = page();
    const fields = (...all: object[]) => {
      target.document.querySelectorAll = () => all;
      return runInPage(target, NOTHING_TYPED);
    };
    expect(await fields()).toBe(true);
    const search = { type: 'search', value: '', defaultValue: '' };
    const box = { type: 'checkbox', value: 'on', defaultValue: '' };
    expect(await fields(search, box)).toBe(true);
    expect(await fields({ ...search, value: 'tea' })).toBe(false);
    // As React leaves a field it controls.
    const typed = { type: 'textarea', value: 'tea', defaultValue: 'tea' };
    expect(await fields(typed)).toBe(false);
    // A note whose last save failed, with its editor closed.
    target.editor.unsaved = 1;
    expect(await fields()).toBe(false);
    expect(await fields()).toBe(true);
    target.editor.isOpen = true;
    expect(await fields()).toBe(false);
  });

  it('knows a page of the web app', async () => {
    const target = page();
    expect(await runInPage(target, IS_WEB_APP)).toBe(false);
    Object.assign(target.window, { __reactRouterContext: {} });
    expect(await runInPage(target, IS_WEB_APP)).toBe(true);
  });

  it('gives up on a page without a router', async () => {
    expect(await runInPage(page(), navigateScript('/library', 30))).toBe(false);
  });

  it('does not wait for a page that hangs or is gone', async () => {
    vi.useFakeTimers();
    const hangs = runInPage(
      { executeJavaScript: () => new Promise(() => {}) },
      refreshScript(),
      1_000,
    );
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await hangs).toBe(false);
    const gone = { executeJavaScript: () => Promise.reject(new Error('gone')) };
    expect(await runInPage(gone, refreshScript())).toBe(false);
  });
});
